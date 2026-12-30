// The home screen widgets: "Quick actions" (new note, today's note, search) and "Recently
// edited" (the open vault's newest notes). Android draws them outside Emerald, also while the
// app isn't running, so they read the vault folder themselves. They only show and open notes;
// changing one here would bypass the sync lock and an open editor.
// What was tapped reaches the interface through WidgetPlugin.kt.
// build-apk.sh copies this file into the generated Android project.
package dev.emerald.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.text.format.DateUtils
import android.util.Log
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import androidx.annotation.RequiresApi
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject

object Widgets {
    /** Start of the intent actions of a tap; the rest is "new", "today", "search" or "note". */
    const val TAP = "dev.emerald.widget."
    const val VAULT = "vault"
    const val PATH = "path"
    private const val MOST = 25

    class Note(val path: String, val modified: Long) {
        val title get() = path.substringAfterLast('/').removeSuffix(".md")
    }

    /** The folder of the vault Emerald opens at start (`vault_restore` in src-tauri/src/lib.rs),
     *  or null before the first vault. app.json also holds server tokens: only the vault names
     *  are used, and nothing of it is logged. */
    fun vault(context: Context): File? {
        val name = try {
            val config = JSONObject(File(context.dataDir, "app.json").readText())
            val list = config.optJSONArray("vaults")
            val vaults = (0 until (list?.length() ?: 0)).map { list!!.getString(it) }
            val last = if (config.isNull("last")) null else config.getString("last")
            last?.takeIf { it in vaults } ?: vaults.firstOrNull()
        } catch (_: Exception) {
            null
        } ?: return null
        return File(context.dataDir, "vaults/$name").takeIf { it.isDirectory }
    }

    /** The notes edited last, newest first. */
    fun recent(vault: File): List<Note> =
        vault.walkTopDown()
            .onEnter { it == vault || !it.name.startsWith(".") }
            .filter { it.name.endsWith(".md") && !it.name.startsWith(".") && it.isFile }
            .map { Note(it.relativeTo(vault).invariantSeparatorsPath, it.lastModified()) }
            .sortedWith(compareByDescending<Note> { it.modified }.thenBy { it.path })
            .take(MOST)
            .toList()

    /** The time for a note of today, the date for an older one. */
    fun time(context: Context, at: Long): String =
        DateUtils.formatDateTime(
            context,
            at,
            if (DateUtils.isToday(at)) DateUtils.FORMAT_SHOW_TIME else DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH,
        )

    /** Opens Emerald with a tap for the interface, or just opens it (null). Android tells
     *  pending intents apart by their action, so each kind of tap has its own. */
    fun open(context: Context, tap: String?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        intent.action = if (tap == null) Intent.ACTION_MAIN else TAP + tap
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** Like `open`, for the rows of the list: Android adds the tapped note to this one, so it
     *  must be changeable. It names Emerald's own activity, so nothing else can receive it. */
    fun openRow(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        intent.action = TAP + "note"
        val changeable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or changeable)
    }

    /** Reading a large vault takes a moment, so widgets are drawn off the main thread, one
     *  after the other. */
    private val worker = Executors.newSingleThreadExecutor()

    fun later(draw: () -> Unit) = worker.execute {
        try {
            draw()
        } catch (e: RuntimeException) {
            Log.w("Emerald", "Couldn't draw a widget", e)
        }
    }

    /** Draw every widget again. The quick actions never change, but "Force stop" in Android's
     *  settings disconnects the buttons of both. */
    fun refresh(context: Context) = later {
        val manager = AppWidgetManager.getInstance(context) ?: return@later
        manager.getAppWidgetIds(ComponentName(context, ActionsWidget::class.java)).forEach { ActionsWidget.draw(context, manager, it) }
        val recent = manager.getAppWidgetIds(ComponentName(context, RecentWidget::class.java))
        if (recent.isNotEmpty()) RecentWidget.draw(context, manager, recent)
    }
}

class ActionsWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) draw(context, manager, id)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        draw(context, manager, id)
    }

    companion object {
        fun draw(context: Context, manager: AppWidgetManager, id: Int) {
            val views = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Android shows the largest of these that fits.
                RemoteViews(mapOf(SizeF(1f, 1f) to buttons(context, false), SizeF(WIDE, TALL) to buttons(context, true)))
            } else {
                // Before Android 12 the smallest width and largest height are those held upright.
                val size = manager.getAppWidgetOptions(id)
                fun fits(width: String, height: String) = size.getInt(width) >= WIDE && size.getInt(height) >= TALL
                RemoteViews(
                    buttons(context, fits(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)),
                    buttons(context, fits(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)),
                )
            }
            manager.updateAppWidget(id, views)
        }

        /** The three buttons, with their names under the icons or, in a small widget, only for
         *  screen readers. */
        private fun buttons(context: Context, words: Boolean): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_actions)
            views.setOnClickPendingIntent(R.id.widget_new, Widgets.open(context, "new"))
            views.setOnClickPendingIntent(R.id.widget_today, Widgets.open(context, "today"))
            views.setOnClickPendingIntent(R.id.widget_search, Widgets.open(context, "search"))
            for (label in intArrayOf(R.id.widget_new_label, R.id.widget_today_label, R.id.widget_search_label)) {
                views.setViewVisibility(label, if (words) View.VISIBLE else View.GONE)
            }
            return views
        }

        /** The size in dp from which the names fit under the icons. */
        private const val WIDE = 200f
        private const val TALL = 72f
    }
}

class RecentWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val done = goAsync()
        Widgets.later {
            try {
                draw(context, manager, ids)
            } finally {
                done.finish()
            }
        }
    }

    companion object {
        fun draw(context: Context, manager: AppWidgetManager, ids: IntArray) {
            val vault = Widgets.vault(context)
            // Android 12 and later take the rows along with the widget. Newer versions also
            // update a list from WidgetListService at the same time as the widget around it,
            // which can bring back an older widget whose buttons no longer work.
            val rows = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) items(context, vault) else null
            for (id in ids) {
                val views = RemoteViews(context.packageName, R.layout.widget_recent)
                views.setTextViewText(R.id.widget_vault, vault?.name ?: context.getString(R.string.widget_no_vault))
                views.setTextViewText(R.id.widget_empty, context.getString(if (vault == null) R.string.widget_start else R.string.widget_no_notes))
                views.setOnClickPendingIntent(R.id.widget_vault, Widgets.open(context, null))
                views.setOnClickPendingIntent(R.id.widget_empty, Widgets.open(context, null))
                // Without a vault there is nowhere to put a note.
                views.setViewVisibility(R.id.widget_new, if (vault == null) View.GONE else View.VISIBLE)
                views.setOnClickPendingIntent(R.id.widget_new, Widgets.open(context, "new"))
                if (rows != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) views.setRemoteAdapter(R.id.widget_list, rows)
                else @Suppress("DEPRECATION") views.setRemoteAdapter(R.id.widget_list, Intent(context, WidgetListService::class.java))
                views.setEmptyView(R.id.widget_list, R.id.widget_empty)
                views.setPendingIntentTemplate(R.id.widget_list, Widgets.openRow(context))
                manager.updateAppWidget(id, views)
            }
            // Otherwise they come from WidgetListService, which reads the folder again now.
            @Suppress("DEPRECATION")
            if (rows == null) manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
        }

        @RequiresApi(Build.VERSION_CODES.S)
        private fun items(context: Context, vault: File?): RemoteViews.RemoteCollectionItems {
            val items = RemoteViews.RemoteCollectionItems.Builder().setHasStableIds(true).setViewTypeCount(1)
            if (vault != null) for (note in Widgets.recent(vault)) items.addItem(id(note), row(context, vault.name, note))
            return items.build()
        }

        fun id(note: Widgets.Note) = note.path.hashCode().toLong()

        fun row(context: Context, vault: String, note: Widgets.Note): RemoteViews {
            val row = RemoteViews(context.packageName, R.layout.widget_recent_row)
            row.setTextViewText(R.id.widget_row_title, note.title)
            row.setTextViewText(R.id.widget_row_time, Widgets.time(context, note.modified))
            row.setOnClickFillInIntent(R.id.widget_row, Intent().putExtra(Widgets.VAULT, vault).putExtra(Widgets.PATH, note.path))
            return row
        }
    }
}

/** The rows of "Recently edited" before Android 12, which asks for them off the main thread. */
class WidgetListService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Rows(applicationContext)

    private class Rows(private val context: Context) : RemoteViewsFactory {
        private var vault = ""
        private var notes = emptyList<Widgets.Note>()

        override fun onCreate() {}
        override fun onDestroy() {}

        override fun onDataSetChanged() {
            val folder = Widgets.vault(context)
            vault = folder?.name ?: ""
            notes = folder?.let { Widgets.recent(it) } ?: emptyList()
        }

        override fun getCount() = notes.size

        override fun getViewAt(position: Int): RemoteViews {
            // The list may have become shorter since Android counted it.
            val note = notes.getOrNull(position) ?: return RemoteViews(context.packageName, R.layout.widget_recent_row)
            return RecentWidget.row(context, vault, note)
        }

        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount() = 1
        override fun getItemId(position: Int) = notes.getOrNull(position)?.let(RecentWidget::id) ?: position.toLong()
        override fun hasStableIds() = true
    }
}
