@file:JvmName("NowPlayingStatus")

package dev.ketsuyumi.nowplayingstatus

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.SystemClock
import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeMethod

/**
 * Now Playing Status's own listener for the Media Bridge app, so it works without Media Controls.
 * A slim copy of Media Controls' native half (private/media-controls): song details only, no
 * controls or cover bytes. Both can run at once: Media Bridge sends to Discord's package, and
 * every receiver registered there gets each update.
 */

// Must match the Media Bridge app (companion/src/main/kotlin/.../Protocol.kt).
private const val BRIDGE = "dev.ketsuyumi.mediabridge"
private const val ACTION_STATE = "$BRIDGE.STATE"
private const val ACTION_COMMAND = "$BRIDGE.COMMAND"
/** Signature permission of Media Bridge: only that app can send Discord a state. */
private const val SEND_PERMISSION = "$BRIDGE.permission.SEND_STATE"

@Volatile private var appContext: Context? = null
@Volatile private var receiver: BroadcastReceiver? = null
@Volatile private var lastState: Intent? = null
@Volatile private var heardAt = 0L
@Volatile private var helloAt = 0L
/** Media Bridge's reply envelope (a PendingIntent to it), which works where broadcasts don't. */
@Volatile private var commandIntent: PendingIntent? = null

private fun context(): Context? {
    appContext?.let { return it }
    val app = runCatching {
        Class.forName("android.app.ActivityThread").getMethod("currentApplication").invoke(null) as? Context
    }.getOrNull() ?: return null
    runCatching { attach(app) }
    return app
}

/** Listens for Media Bridge and says hello. Safe to call more than once. */
private fun attach(context: Context) {
    val app = context.applicationContext ?: context
    appContext = app
    if (receiver == null) {
        val listener = object : BroadcastReceiver() {
            // Never let a bad message from outside throw here: it would close Discord.
            override fun onReceive(context: Context, intent: Intent) {
                runCatching {
                    intent.extras?.size() // reads the whole message now, so a broken one fails here
                    lastState = intent
                    @Suppress("DEPRECATION")
                    val envelope: PendingIntent? = intent.getParcelableExtra("commandIntent")
                    if (envelope != null) commandIntent = envelope
                    heardAt = SystemClock.elapsedRealtime()
                }
            }
        }
        val filter = IntentFilter(ACTION_STATE)
        val registered = runCatching {
            if (Build.VERSION.SDK_INT >= 33) {
                app.registerReceiver(listener, filter, SEND_PERMISSION, null, Context.RECEIVER_EXPORTED)
            } else {
                app.registerReceiver(listener, filter, SEND_PERMISSION, null)
            }
        }.isSuccess
        if (registered) receiver = listener
    }
    hello()
}

/** Tells Media Bridge this Discord's package name, so it sends updates here. */
private fun hello(command: String = "hello"): Boolean {
    val context = appContext ?: context() ?: return false
    val extras = Intent()
        .putExtra("command", command)
        .putExtra("position", 0L)
        .putExtra("from", context.packageName)
    val envelope = commandIntent
    val sent = envelope != null && runCatching { envelope.send(context, 0, extras) }.isSuccess
    if (!sent && runCatching { context.sendBroadcast(Intent(ACTION_COMMAND).putExtras(extras)) }.isFailure) return false
    helloAt = SystemClock.elapsedRealtime()
    return true
}

/** The last state, with the position moved forward to now. Numbers are doubles for React Native. */
private fun stateMap(): Map<String, Any?> {
    val now = SystemClock.elapsedRealtime()
    val intent = lastState
        ?: return mapOf(
            "heard" to false,
            "sinceHello" to if (helloAt == 0L) -1.0 else (now - helloAt).toDouble(),
        )
    val playing = intent.getBooleanExtra("playing", false)
    val position = intent.getLongExtra("position", 0L)
    val updated = intent.getLongExtra("updated", 0L)
    val speed = intent.getFloatExtra("speed", 1f)
    val duration = intent.getLongExtra("duration", 0L)
    var current = if (playing && updated > 0) position + ((now - updated) * speed).toLong() else position
    if (duration > 0) current = current.coerceIn(0L, duration)
    return mapOf(
        "heard" to true,
        "access" to intent.getBooleanExtra("access", false),
        "active" to intent.getBooleanExtra("active", false),
        "app" to intent.getStringExtra("app"),
        "package" to intent.getStringExtra("package"),
        "title" to intent.getStringExtra("title"),
        "artist" to intent.getStringExtra("artist"),
        "album" to intent.getStringExtra("album"),
        "playing" to playing,
        "position" to current.toDouble(),
        "duration" to duration.toDouble(),
        "artUrl" to intent.getStringExtra("artUrl"),
        "age" to (now - heardAt).toDouble(),
    )
}

val nowPlayingStatus = plugin {
    start {
        withAppContext { context -> runCatching { attach(context) } }
        registerNativeMethod("nowPlayingStatus.state") {
            runCatching { stateMap() }.getOrElse { mapOf("heard" to false, "sinceHello" to -1.0) }
        }
        registerNativeMethod("nowPlayingStatus.hello") {
            runCatching { hello(if ((it.firstOrNull() as? String) == "request") "request" else "hello") }.getOrDefault(false)
        }
    }

    stop {
        receiver?.let { runCatching { appContext?.unregisterReceiver(it) } }
        receiver = null
        lastState = null
        commandIntent = null
    }
}
