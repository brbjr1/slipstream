package dev.slipstream.updater

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlin.concurrent.thread

/**
 * Updates the app in place to the release its server names (JavaScript decides when, see
 * src/update). Three steps, each one call:
 *
 * - `download(url, sha256, fileName)`: fetches the APK into the cache (`cacheDir/updates`),
 *   following redirects (GitHub's release assets redirect to their storage), reporting
 *   `onDownloadProgress` events and hashing as it goes. A file whose SHA-256 is not the expected
 *   one is deleted and refused (`ERR_CHECKSUM`); nothing unverified is ever kept.
 * - `canInstallPackages()` / `openInstallPermissionSettings()`: Android's "install unknown apps"
 *   permission for this app, asked once in the system's own screen.
 * - `install(path)`: hands a downloaded APK to Android's PackageInstaller in a session. Android
 *   shows its confirmation, installs over this app (same package, same signing key) and restarts
 *   it. The promise settles with the outcome: refused, cancelled or failed with Android's reason.
 *
 * `scheduleUpdates(server)` has Android do the same at night without the app being opened
 * (UpdateJob.kt); `setPlaying` holds that off while something plays.
 *
 * `versionName()` is the installed app's version. Every step is logged
 * (`adb logcat -s SlipstreamUpdater`).
 */
class AppUpdaterModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var cancelled = false

  /** The install waiting for Android's answer, by session id. */
  private val pending = mutableMapOf<Int, Promise>()
  private var receiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("SlipstreamAppUpdater")

    Events(PROGRESS_EVENT)

    // An update that was installed (or left behind) is no use any more.
    OnCreate { updatesDir(context).listFiles()?.forEach { it.delete() } }

    OnDestroy {
      receiver?.let { runCatching { context.unregisterReceiver(it) } }
      receiver = null
    }

    Function("versionName") { versionName(context) }

    Function("canInstallPackages") { canInstallPackages(context) }

    AsyncFunction("openInstallPermissionSettings") { promise: Promise ->
      openInstallPermissionSettings(promise)
    }

    AsyncFunction("download") { url: String, sha256: String, fileName: String, promise: Promise ->
      download(url, sha256, fileName, promise)
    }

    Function("cancelDownload") { cancelled = true }

    // The nightly update (UpdateJob): from which server, and never while something plays.
    Function("scheduleUpdates") { server: String? -> UpdateJob.schedule(context, server) }

    Function("setPlaying") { value: Boolean -> playing = value }

    AsyncFunction("install") { path: String, promise: Promise -> install(path, promise) }
  }

  private fun openInstallPermissionSettings(promise: Promise) {
    val context = this.context
    val activity = appContext.currentActivity
    val intents =
      listOf(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")),
        // Some TV systems leave out the per-app screen; the security settings hold the switch.
        Intent(Settings.ACTION_SECURITY_SETTINGS),
      )
    for (intent in intents) {
      try {
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        promise.resolve(null)
        return
      } catch (error: ActivityNotFoundException) {
        Log.w(TAG, "no settings screen for ${intent.action}")
      }
    }
    promise.reject("ERR_NO_SETTINGS", "No settings screen allows installing apps", null)
  }

  private fun download(url: String, sha256: String, fileName: String, promise: Promise) {
    if (!FILE_NAME.matches(fileName)) {
      promise.reject("ERR_DOWNLOAD", "Not an APK file name: $fileName", null)
      return
    }
    if (!SHA256.matches(sha256)) {
      promise.reject("ERR_CHECKSUM", "Not a SHA-256: $sha256", null)
      return
    }
    if (downloading) {
      promise.reject("ERR_DOWNLOAD_BUSY", "A download is already running", null)
      return
    }
    val context = this.context
    downloading = true
    cancelled = false
    thread(name = "SlipstreamUpdateDownload") {
      try {
        val target = fetchVerified(context, url, sha256, fileName, false, { cancelled }, ::progress)
        Log.i(TAG, "downloaded and verified $fileName (${target.length()} bytes)")
        promise.resolve(target.absolutePath)
      } catch (error: ChecksumException) {
        Log.w(TAG, "checksum mismatch for $fileName: ${error.message}")
        promise.reject("ERR_CHECKSUM", error.message, null)
      } catch (error: CancelledException) {
        promise.reject("ERR_DOWNLOAD_CANCELLED", "The download was cancelled", null)
      } catch (error: HttpStatusException) {
        Log.w(TAG, "download failed: HTTP ${error.status} for $url")
        promise.reject("ERR_DOWNLOAD_HTTP", "HTTP ${error.status}", error)
      } catch (error: Exception) {
        Log.w(TAG, "download failed", error)
        promise.reject("ERR_DOWNLOAD", error.message ?: error.javaClass.simpleName, error)
      } finally {
        downloading = false
      }
    }
  }

  private fun progress(received: Long, total: Long) {
    sendEvent(
      PROGRESS_EVENT,
      mapOf("received" to received.toDouble(), "total" to (if (total > 0) total.toDouble() else null)),
    )
  }

  private fun install(path: String, promise: Promise) {
    val context = this.context
    val file = File(path)
    val dir = updatesDir(context)
    // Only what `download` verified, never a file from elsewhere.
    if (file.canonicalFile.parentFile != dir.canonicalFile || !file.isFile) {
      promise.reject("ERR_INSTALL_FAILED", "Not a downloaded update: $path", null)
      return
    }
    if (!canInstallPackages(context)) {
      promise.reject("ERR_INSTALL_PERMISSION", "Installing apps is not allowed for Slipstream", null)
      return
    }
    thread(name = "SlipstreamUpdateInstall") {
      var sessionId = -1
      try {
        commitInstall(context, file, ACTION_INSTALL_STATUS) {
          sessionId = it
          synchronized(pending) { pending[it] = promise }
          listen(context)
        }
      } catch (error: Exception) {
        Log.w(TAG, "install failed", error)
        synchronized(pending) { pending.remove(sessionId) }
        promise.reject("ERR_INSTALL_FAILED", error.message ?: error.javaClass.simpleName, error)
      }
    }
  }

  /** Registers the receiver for install results, once. */
  @Synchronized
  private fun listen(context: Context) {
    if (receiver != null) return
    val created =
      object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = onInstallStatus(context, intent)
      }
    val filter = IntentFilter(ACTION_INSTALL_STATUS)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(created, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      context.registerReceiver(created, filter)
    }
    receiver = created
  }

  private fun onInstallStatus(context: Context, intent: Intent) {
    val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
    Log.i(TAG, "install session $sessionId: status $status $message")
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val confirm =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
          @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }
      if (confirm == null) {
        settle(sessionId) { it.reject("ERR_INSTALL_FAILED", "Android did not ask to confirm", null) }
        return
      }
      try {
        val activity = appContext.currentActivity
        if (activity != null) {
          activity.startActivity(confirm)
        } else {
          context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
      } catch (error: Exception) {
        settle(sessionId) { it.reject("ERR_INSTALL_FAILED", error.message ?: "No confirmation", error) }
      }
      return
    }
    settle(sessionId) { promise ->
      when (status) {
        PackageInstaller.STATUS_SUCCESS -> promise.resolve("installed")
        PackageInstaller.STATUS_FAILURE_ABORTED ->
          promise.reject("ERR_INSTALL_CANCELLED", message.ifEmpty { "Cancelled" }, null)
        // Signed with another key than the installed app (a debug build, or someone else's).
        PackageInstaller.STATUS_FAILURE_CONFLICT,
        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
          promise.reject("ERR_INSTALL_CONFLICT", message.ifEmpty { "Conflict" }, null)
        PackageInstaller.STATUS_FAILURE_STORAGE ->
          promise.reject("ERR_INSTALL_STORAGE", message.ifEmpty { "Not enough storage" }, null)
        PackageInstaller.STATUS_FAILURE_BLOCKED ->
          promise.reject("ERR_INSTALL_BLOCKED", message.ifEmpty { "Blocked" }, null)
        else -> promise.reject("ERR_INSTALL_FAILED", message.ifEmpty { "Status $status" }, null)
      }
    }
  }

  private fun settle(sessionId: Int, action: (Promise) -> Unit) {
    val promise = synchronized(pending) { pending.remove(sessionId) } ?: return
    action(promise)
  }

  private companion object {
    const val PROGRESS_EVENT = "onDownloadProgress"
    const val ACTION_INSTALL_STATUS = "dev.slipstream.updater.INSTALL_STATUS"
    val SHA256 = Regex("^[0-9A-Fa-f]{64}$")
  }
}
