package dev.slipstream.updater

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.SystemClock
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/* What the app's own update (AppUpdaterModule) and the nightly one (UpdateJob) share. */

internal const val TAG = "SlipstreamUpdater"
private const val PROGRESS_MILLIS = 200L
private const val MAX_REDIRECTS = 5

internal val FILE_NAME = Regex("^[A-Za-z0-9._-]+\\.apk$")

/** An update is being fetched, by either; both use the one updates folder. */
@Volatile internal var downloading = false

/** The player is open. False in a process that only runs the nightly job. */
@Volatile internal var playing = false

internal class CancelledException : Exception()

internal class ChecksumException(message: String) : Exception(message)

internal class HttpStatusException(val status: Int) : IOException("HTTP $status")

internal fun versionName(context: Context): String =
  try {
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: ""
  } catch (error: Exception) {
    ""
  }

internal fun canInstallPackages(context: Context): Boolean =
  Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

internal fun updatesDir(context: Context): File = File(context.cacheDir, "updates").apply { mkdirs() }

/** Fetches `url` into the updates folder; a file with another SHA-256 is deleted and refused. */
internal fun fetchVerified(
  context: Context,
  url: String,
  sha256: String,
  fileName: String,
  httpsOnly: Boolean = false,
  isCancelled: () -> Boolean = { false },
  progress: (Long, Long) -> Unit = { _, _ -> },
): File {
  val dir = updatesDir(context)
  dir.listFiles()?.forEach { it.delete() }
  val partial = File(dir, "$fileName.part")
  val target = File(dir, fileName)
  val connection = openUrl(url, context, httpsOnly)
  try {
    val total = connection.contentLengthLong
    val digest = MessageDigest.getInstance("SHA-256")
    var received = 0L
    var lastEvent = 0L
    connection.inputStream.use { input ->
      partial.outputStream().use { output ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          if (isCancelled()) throw CancelledException()
          val read = input.read(buffer)
          if (read < 0) break
          output.write(buffer, 0, read)
          digest.update(buffer, 0, read)
          received += read
          val now = SystemClock.elapsedRealtime()
          if (now - lastEvent >= PROGRESS_MILLIS) {
            lastEvent = now
            progress(received, total)
          }
        }
      }
    }
    progress(received, total)
    if (total > 0 && received != total) throw IOException("Got $received of $total bytes")
    val actual = digest.digest().joinToString("") { "%02x".format(it) }
    if (!actual.equals(sha256, ignoreCase = true)) {
      throw ChecksumException("Expected SHA-256 $sha256, got $actual")
    }
    if (!partial.renameTo(target)) throw IOException("Could not keep $fileName")
    return target
  } finally {
    partial.delete()
    connection.disconnect()
  }
}

/**
 * An open GET with a 200 answer, after following up to five redirects by hand:
 * HttpURLConnection does not follow one that changes the protocol (http to https).
 * `httpsOnly` refuses plain http anywhere on the way.
 */
internal fun openUrl(url: String, context: Context, httpsOnly: Boolean = false): HttpURLConnection {
  var current = URL(url)
  repeat(MAX_REDIRECTS + 1) {
    if (current.protocol != "https" && (httpsOnly || current.protocol != "http")) {
      throw IOException("Unsupported URL $current")
    }
    val connection = current.openConnection() as HttpURLConnection
    connection.instanceFollowRedirects = false
    connection.connectTimeout = 15_000
    connection.readTimeout = 30_000
    connection.setRequestProperty("User-Agent", "Slipstream-Android/${versionName(context)}")
    val status = connection.responseCode
    when (status) {
      HttpURLConnection.HTTP_OK -> return connection
      HttpURLConnection.HTTP_MOVED_PERM,
      HttpURLConnection.HTTP_MOVED_TEMP,
      HttpURLConnection.HTTP_SEE_OTHER,
      307,
      308 -> {
        val location = connection.getHeaderField("Location")
        connection.disconnect()
        if (location == null) throw HttpStatusException(status)
        current = URL(current, location)
      }
      else -> {
        connection.disconnect()
        throw HttpStatusException(status)
      }
    }
  }
  throw IOException("Too many redirects")
}

/**
 * Hands a verified APK to Android's installer, which answers with a broadcast of `statusAction`.
 * `beforeCommit` hears the session's id first. An update of itself may skip Android's question
 * from Android 12 on (UPDATE_PACKAGES_WITHOUT_USER_ACTION); Android decides.
 */
internal fun commitInstall(
  context: Context,
  file: File,
  statusAction: String,
  beforeCommit: (Int) -> Unit = {},
) {
  val installer = context.packageManager.packageInstaller
  val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
  params.setAppPackageName(context.packageName)
  params.setSize(file.length())
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
  }
  val sessionId = installer.createSession(params)
  try {
    installer.openSession(sessionId).use { session ->
      session.openWrite("slipstream.apk", 0, file.length()).use { output ->
        file.inputStream().use { input -> input.copyTo(output) }
        session.fsync(output)
      }
      beforeCommit(sessionId)
      val intent =
        Intent(statusAction)
          .setPackage(context.packageName)
          .putExtra(PackageInstaller.EXTRA_SESSION_ID, sessionId)
      // Mutable: the installer adds the status to it. Explicit (package set), as Android 14
      // requires of a mutable PendingIntent.
      val flags =
        PendingIntent.FLAG_UPDATE_CURRENT or
          (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
      session.commit(PendingIntent.getBroadcast(context, sessionId, intent, flags).intentSender)
    }
  } catch (error: Exception) {
    runCatching { installer.abandonSession(sessionId) }
    throw error
  }
}
