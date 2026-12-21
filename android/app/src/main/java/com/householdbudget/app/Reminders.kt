package com.householdbudget.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.serialization.Serializable
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/** One reminder from the server (GET /api/reminders): for now, tax instalments. */
@Serializable data class Reminder(val id: String, val remindOn: String, val due: String, val title: String, val body: String)
@Serializable data class RemindersReply(val reminders: List<Reminder> = emptyList())

/**
 * Tax instalment reminders. The server works out the dates and amounts for whoever is signed in; this schedules
 * them on the phone (WorkManager, which survives restarts) for 9 am on each reminder day. Nothing goes through
 * Google's push service, so they arrive even away from home, with the amounts from the last check-in.
 */
object Reminders {
    private const val TAG = "reminder"
    private const val REFRESH = "reminder-refresh"
    private const val CHANNEL = "instalments"

    /** 9 am on a YYYY-MM-DD day, in the phone's time zone. */
    fun fireAt(day: String, zone: ZoneId = ZoneId.systemDefault()): Instant? =
        runCatching { LocalDate.parse(day).atTime(9, 0).atZone(zone).toInstant() }.getOrNull()

    /**
     * Which reminders to schedule, and how long until each. A reminder day that has passed while its due date
     * hasn't (the app wasn't opened that week) is said right away, but only once (`shown`).
     */
    fun plan(list: List<Reminder>, now: Instant, today: String, shown: Set<String>, zone: ZoneId = ZoneId.systemDefault()): List<Pair<Reminder, Duration>> =
        list.mapNotNull { r ->
            val at = fireAt(r.remindOn, zone) ?: return@mapNotNull null
            when {
                at.isAfter(now) -> r to Duration.between(now, at)
                r.due >= today && shownKey(r.id, r.due) !in shown -> r to Duration.ZERO
                else -> null
            }
        }

    /** How a reminder that was already said is remembered. */
    fun shownKey(id: String, due: String) = id + due

    /** The remembered set with one more reminder said (only the most recent 40 are kept). */
    fun withShown(shown: Set<String>, key: String): Set<String> = (shown - key + key).toList().takeLast(40).toSet()

    /** Remember that a reminder was said, so a later reschedule doesn't say it again. */
    @Synchronized fun markShown(context: Context, id: String, due: String) {
        val prefs = context.getSharedPreferences("budget", Context.MODE_PRIVATE)
        val shown = prefs.getStringSet("remindersShown", emptySet())!!
        prefs.edit().putStringSet("remindersShown", withShown(shown, shownKey(id, due))).apply()
    }

    /** Replace the scheduled reminders with these. */
    @Synchronized fun schedule(context: Context, list: List<Reminder>) {
        val wm = WorkManager.getInstance(context)
        wm.cancelAllWorkByTag(TAG)
        val prefs = context.getSharedPreferences("budget", Context.MODE_PRIVATE)
        val shown = prefs.getStringSet("remindersShown", emptySet())!!.toMutableSet()
        for ((r, wait) in plan(list, Instant.now(), LocalDate.now().toString(), shown)) {
            if (wait.isZero) shown += shownKey(r.id, r.due)
            val work = OneTimeWorkRequestBuilder<NotifyWorker>()
                .setInitialDelay(wait.toMillis(), TimeUnit.MILLISECONDS)
                .setInputData(workDataOf("id" to r.id, "due" to r.due, "title" to r.title, "body" to r.body))
                .addTag(TAG).build()
            wm.enqueueUniqueWork("reminder-${r.id}", ExistingWorkPolicy.REPLACE, work)
        }
        prefs.edit().putStringSet("remindersShown", shown.toList().takeLast(40).toSet()).apply()
    }

    /** Take away every scheduled reminder and stop refreshing (signed out). */
    fun clear(context: Context) {
        val wm = WorkManager.getInstance(context)
        wm.cancelAllWorkByTag(TAG)
        wm.cancelUniqueWork(REFRESH)
    }

    /** Refresh the amounts twice a day in the background, when there's a connection. */
    fun keepFresh(context: Context) {
        val work = PeriodicWorkRequestBuilder<RefreshWorker>(12, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(REFRESH, ExistingPeriodicWorkPolicy.KEEP, work)
    }

    fun canNotify(context: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    internal fun show(context: Context, id: String, title: String, body: String) {
        if (!canNotify(context)) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Tax instalment reminders", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "A week before each tax instalment is due, with how much to pay."
        })
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title).setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(open).setAutoCancel(true).build()
        runCatching { NotificationManagerCompat.from(context).notify(id.hashCode(), n) }
    }
}

class NotifyWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val d = inputData
        val id = d.getString("id") ?: ""
        Reminders.show(applicationContext, id, d.getString("title") ?: return Result.success(), d.getString("body") ?: "")
        // said on time: remember it, so rescheduling later that week (the app opened again) doesn't say it twice
        d.getString("due")?.let { Reminders.markShown(applicationContext, id, it) }
        return Result.success()
    }
}

class RefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        Api.get(applicationContext).refreshReminders()
        return Result.success()
    }
}
