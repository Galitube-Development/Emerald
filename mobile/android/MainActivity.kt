// Replaces the MainActivity Tauri generates (build-apk.sh copies it over). Same as Tauri's,
// plus room for the keyboard: the app draws edge to edge, so Android no longer shrinks it
// when the keyboard opens. The content view gets a bottom padding as tall as the keyboard,
// so the web view ends where the keyboard starts and the formatting bar sits on top of it.
// It also makes sure a tap on a home screen widget is acted on once, and never lost.
package dev.emerald.mobile

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // When Android brings Emerald back later, from Recents or after ending it in the
    // background, it hands over the intent it was first started with again. A widget tap in
    // there was acted on long ago: another empty note would be a surprise.
    val again = savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (again && intent.action?.startsWith(Widgets.TAP) == true) intent.action = Intent.ACTION_MAIN
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(0, 0, 0, ime.bottom)
      // The keyboard is handled here; the web view still gets the status and navigation
      // bar insets for env(safe-area-inset-*).
      WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE).build()
    }
  }

  override fun onNewIntent(intent: Intent) {
    // The plugins may still be starting; they look at the activity's intent when they do.
    setIntent(intent)
    super.onNewIntent(intent)
  }
}
