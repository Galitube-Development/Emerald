// The app's side of the home screen widgets (Widgets.kt): hands what was tapped to the
// interface, which asks for it with `pending`, and draws the widgets again after a change.
// A tap arrives as an intent, either when Emerald starts or, while it runs, through onNewIntent.
// build-apk.sh copies this file into the generated Android project.
package dev.emerald.mobile

import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin
class WidgetPlugin(private val activity: Activity) : Plugin(activity) {
    /** The tap made last, until the interface has taken it. */
    private var waiting: JSObject? = null

    override fun load(webView: WebView) {
        take(activity.intent)
    }

    override fun onNewIntent(intent: Intent) {
        take(intent)
    }

    private fun take(intent: Intent?) {
        val action = intent?.action ?: return
        if (!action.startsWith(Widgets.TAP)) return
        val tap = JSObject()
        tap.put("action", action.removePrefix(Widgets.TAP))
        intent.getStringExtra(Widgets.VAULT)?.let { tap.put("vault", it) }
        intent.getStringExtra(Widgets.PATH)?.let { tap.put("path", it) }
        waiting = tap
        // Seen once: coming back to Emerald later must not do it again.
        intent.action = Intent.ACTION_MAIN
    }

    /** The tap waiting to be acted on, as `{ action, vault, path }`, or `{}` if none. */
    @Command
    fun pending(invoke: Invoke) {
        val tap = waiting
        waiting = null
        invoke.resolve(tap ?: JSObject())
    }

    @Command
    fun refresh(invoke: Invoke) {
        Widgets.refresh(activity.applicationContext)
        invoke.resolve()
    }
}
