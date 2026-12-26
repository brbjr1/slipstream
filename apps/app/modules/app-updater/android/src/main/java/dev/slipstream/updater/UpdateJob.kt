package dev.slipstream.updater

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.util.Log
import java.util.Calendar
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * The nightly update: Android starts this every hour, and between 2 and 5 at night it installs the
 * release the server names, when that is newer and nothing plays. Android 12 and later let an app
 * update itself without asking; older ones are left to the prompt when the app is opened. The
 * download comes over https only and is checked against the release's SHA-256, and Android refuses an APK signed with
 * another key.
 */
class UpdateJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    thread(name = "SlipstreamNightlyUpdate") {
      try {
        if (Calendar.getInstance().get(Calendar.HOUR_OF_DAY) in NIGHT) update(applicationContext)
      } catch (error: Exception) {
        Log.w(TAG, "nightly update failed", error)
      } finally {
        jobFinished(params, false)
      }
    }
    return true
  }

  // Cut off (no network any more): the next hour starts over.
  override fun onStopJob(params: JobParameters): Boolean = false

  private fun update(context: Context) {
    val server = prefs(context).getString(SERVER, null) ?: return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !canInstallPackages(context)) return
    if (playing || downloading) return
    val release = JSONObject(text("$server/api/clients/release", context))
    val version = release.getString("version")
    if (!isNewer(version, versionName(context))) return
    val downloads = release.getJSONArray("downloads")
    val apk =
      (0 until downloads.length())
        .map { downloads.getJSONObject(it) }
        .firstOrNull { it.optString("platform") == "android" && it.optString("format") == "apk" }
        ?: return
    val url = apk.getString("url")
    val fileName = url.substringAfterLast('/')
    if (!FILE_NAME.matches(fileName)) return
    val sha256 =
      text(apk.getString("checksumsUrl"), context)
        .lines()
        .firstOrNull { it.endsWith(" $fileName") || it.endsWith("*$fileName") }
        ?.substringBefore(' ') ?: return
    downloading = true
    try {
      val file = fetchVerified(context, url, sha256, fileName, httpsOnly = true)
      // Somebody may have started watching, or left the server, meanwhile.
      if (playing || prefs(context).getString(SERVER, null) != server) return
      Log.i(TAG, "nightly update to $version")
      context.packageManager.packageInstaller.mySessions.forEach {
        runCatching { context.packageManager.packageInstaller.abandonSession(it.sessionId) }
      }
      commitInstall(context, file, "dev.slipstream.updater.NIGHTLY_STATUS")
    } finally {
      downloading = false
    }
  }

  private fun text(url: String, context: Context): String {
    val connection = openUrl(url, context, httpsOnly = true)
    try {
      return connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
      connection.disconnect()
    }
  }

  companion object {
    private const val JOB_ID = 4711
    private const val SERVER = "server"
    private val NIGHT = 2..4

    private fun prefs(context: Context) =
      context.getSharedPreferences("slipstream-updater", Context.MODE_PRIVATE)

    /**
     * Keeps the nightly job going for `server`, over restarts of the device too; without a server,
     * or with one on plain http, there is none.
     */
    fun schedule(context: Context, server: String?) {
      val scheduler = context.getSystemService(JobScheduler::class.java)
      if (server == null || !server.startsWith("https://")) {
        prefs(context).edit().remove(SERVER).apply()
        scheduler.cancel(JOB_ID)
        return
      }
      prefs(context).edit().putString(SERVER, server).apply()
      if (scheduler.allPendingJobs.any { it.id == JOB_ID }) return
      scheduler.schedule(
        JobInfo.Builder(JOB_ID, ComponentName(context, UpdateJob::class.java))
          .setPeriodic(60 * 60 * 1000L)
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
          .setPersisted(true)
          .build()
      )
    }

    /** The numbers of both versions compared in turn: 0.1.13-bb.9 < 0.1.13-bb.10. */
    internal fun isNewer(version: String, installed: String): Boolean {
      val (a, b) = listOf(version, installed).map { v -> Regex("\\d+").findAll(v).map { it.value.toLong() }.toList() }
      for (i in 0 until minOf(a.size, b.size)) if (a[i] != b[i]) return a[i] > b[i]
      return false
    }
  }
}
