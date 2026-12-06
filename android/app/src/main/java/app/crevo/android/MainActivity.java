package app.crevo.android;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register CrevoNative BEFORE super.onCreate() so Capacitor injects it into the
        // WebView bridge from the very first page load (zero race condition).
        registerPlugin(CrevoNativePlugin.class);
        super.onCreate(savedInstanceState);

        // Keep WebView cleanly below the Android status bar and above the 3-button/gesture nav bar
        // on Android 15/16+ (where edge-to-edge is enforced by default)
        getWindow().setStatusBarColor(Color.WHITE);
        getWindow().setNavigationBarColor(Color.WHITE);
        WindowInsetsControllerCompat insetsController =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(true);
            insetsController.setAppearanceLightNavigationBars(true);
        }

        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            rootView.setBackgroundColor(Color.WHITE);
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(rootView);
        }

        setupWebViewDownloadFallback();
        handleShareIntent(getIntent());
    }

    private void setupWebViewDownloadFallback() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        webView.setDownloadListener((urlString, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (urlString == null || !(urlString.startsWith("https://") || urlString.startsWith("http://"))) return;
            String filename = URLUtil.guessFileName(urlString, contentDisposition, mimetype);
            new Thread(() -> {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(urlString);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(120000);
                    if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                        throw new IOException("HTTP " + conn.getResponseCode());
                    }
                    String resolvedMime = (mimetype != null && !mimetype.trim().isEmpty())
                            ? mimetype
                            : conn.getContentType();
                    try (InputStream in = conn.getInputStream()) {
                        CrevoNativePlugin.SavedMediaResult saved =
                                CrevoNativePlugin.saveStreamToMediaStore(MainActivity.this, in, filename, resolvedMime);
                        runOnUiThread(() -> Toast.makeText(
                                MainActivity.this,
                                "Saved to " + saved.folder,
                                Toast.LENGTH_SHORT
                        ).show());
                    }
                } catch (Exception ex) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "Download failed",
                            Toast.LENGTH_SHORT
                    ).show());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }).start();
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
        if (Intent.ACTION_SEND.equals(action) && type != null && type.startsWith("text/")) {
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (sharedText != null && !sharedText.trim().isEmpty()) {
                final String quoted = JSONObject.quote(sharedText.trim());
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().post(() -> {
                        String js = "try { localStorage.setItem('crevo.sharedText', " + quoted + "); "
                                + "window.dispatchEvent(new CustomEvent('crevo:shared-text', { detail: " + quoted + " })); } catch(e) {}";
                        getBridge().getWebView().evaluateJavascript(js, null);
                    });
                }
            }
        }
    }
}
