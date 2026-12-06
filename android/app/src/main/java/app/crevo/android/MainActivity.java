package app.crevo.android;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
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

        setupNativeWebViewHooks();
        handleShareIntent(getIntent());
    }

    private void setupNativeWebViewHooks() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        webView.addJavascriptInterface(new CrevoNativeBridge(), "CrevoNative");
        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url != null && (url.startsWith("https://") || url.startsWith("http://"))) {
                String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                saveUrlAsync("dl_" + System.currentTimeMillis(), url, filename, mimetype, true);
            }
        });
    }

    public class CrevoNativeBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public void saveUrl(String requestId, String url, String filename, String mimeType) {
            saveUrlAsync(requestId, url, filename, mimeType, false);
        }

        @JavascriptInterface
        public void saveBase64(String requestId, String base64Data, String filename, String mimeType) {
            saveBase64Async(requestId, base64Data, filename, mimeType);
        }

        @JavascriptInterface
        public void openSavedFile(String contentUri, String mimeType) {
            runOnUiThread(() -> {
                try {
                    if (contentUri != null && !contentUri.trim().isEmpty()) {
                        Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                        String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty()) ? mimeType : "image/*";
                        viewIntent.setDataAndType(Uri.parse(contentUri), resolvedMime);
                        viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(viewIntent);
                        return;
                    }
                } catch (Exception ignored) {
                    // Fall through to opening Gallery directly
                }
                try {
                    Intent galleryIntent = new Intent(Intent.ACTION_VIEW, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
                    galleryIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(galleryIntent);
                } catch (Exception ignored) {
                    Toast.makeText(MainActivity.this, "Open Gallery → Crevo AI album", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void reloadFresh() {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            WebView webView = getBridge().getWebView();
            webView.post(() -> {
                webView.clearCache(true);
                webView.reload();
            });
        }
    }

    private void saveUrlAsync(String requestId, String urlString, String filename, String mimeType, boolean showToast) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                if (urlString == null || !(urlString.startsWith("https://") || urlString.startsWith("http://"))) {
                    throw new IOException("Unsupported download URL");
                }
                URL url = new URL(urlString);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(120000);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException("Server returned HTTP " + status);
                }
                String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty())
                        ? mimeType
                        : conn.getContentType();
                try (InputStream in = conn.getInputStream()) {
                    SavedMediaResult saved = saveStreamToMediaStore(in, filename, resolvedMime);
                    dispatchDownloadResult(requestId, true, saved.folder, saved.uri, saved.mime, null);
                    if (showToast) {
                        runOnUiThread(() -> Toast.makeText(
                                MainActivity.this,
                                "Saved to " + saved.folder,
                                Toast.LENGTH_SHORT
                        ).show());
                    }
                }
            } catch (Exception ex) {
                String msg = ex.getMessage() != null ? ex.getMessage() : "Download failed";
                dispatchDownloadResult(requestId, false, null, null, null, msg);
                if (showToast) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "Download failed: " + msg,
                            Toast.LENGTH_SHORT
                    ).show());
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    private void saveBase64Async(String requestId, String base64Data, String filename, String mimeType) {
        new Thread(() -> {
            try {
                if (base64Data == null || base64Data.isEmpty()) {
                    throw new IOException("Empty file data");
                }
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                try (InputStream in = new ByteArrayInputStream(bytes)) {
                    SavedMediaResult saved = saveStreamToMediaStore(in, filename, mimeType);
                    dispatchDownloadResult(requestId, true, saved.folder, saved.uri, saved.mime, null);
                }
            } catch (Exception ex) {
                String msg = ex.getMessage() != null ? ex.getMessage() : "Save failed";
                dispatchDownloadResult(requestId, false, null, null, null, msg);
            }
        }).start();
    }

    private static class SavedMediaResult {
        final String folder;
        final String uri;
        final String mime;

        SavedMediaResult(String folder, String uri, String mime) {
            this.folder = folder;
            this.uri = uri;
            this.mime = mime;
        }
    }

    private String sanitizeFileName(String rawName, String mime) {
        String base = (rawName == null ? "" : rawName).replaceAll("[^a-zA-Z0-9._-]", "_");
        if (base.isEmpty()) {
            String ext = mime.startsWith("video/") ? ".mp4" : mime.startsWith("text/") ? ".txt" : ".png";
            base = "crevo-" + System.currentTimeMillis() + ext;
        }
        return base;
    }

    private String inferMimeType(String rawMime, String filename) {
        if (rawMime != null && !rawMime.trim().isEmpty()) {
            String cleaned = rawMime.split(";")[0].trim().toLowerCase();
            if (!cleaned.equals("application/octet-stream")) return cleaned;
        }
        String lower = (filename == null ? "" : filename).toLowerCase();
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".zip")) return "application/zip";
        return "image/png";
    }

    private SavedMediaResult saveStreamToMediaStore(InputStream in, String rawFilename, String rawMime) throws IOException {
        String mime = inferMimeType(rawMime, rawFilename);
        String safeName = sanitizeFileName(rawFilename, mime);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContentResolver();
            Uri collection;
            String relativePath;
            String displayFolder;

            if (mime.startsWith("image/")) {
                collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                relativePath = Environment.DIRECTORY_PICTURES + "/Crevo AI";
                displayFolder = "Gallery (Pictures/Crevo AI)";
            } else if (mime.startsWith("video/")) {
                collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
                relativePath = Environment.DIRECTORY_MOVIES + "/Crevo AI";
                displayFolder = "Gallery (Movies/Crevo AI)";
            } else {
                collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                relativePath = Environment.DIRECTORY_DOWNLOADS + "/Crevo AI";
                displayFolder = "Downloads/Crevo AI";
            }

            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri itemUri = resolver.insert(collection, values);
            if (itemUri == null) {
                throw new IOException("Could not create MediaStore entry");
            }

            try (OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    throw new IOException("Could not open MediaStore output stream");
                }
                byte[] buf = new byte[16384];
                int read;
                while ((read = in.read(buf)) != -1) {
                    out.write(buf, 0, read);
                }
                out.flush();
            } catch (IOException writeErr) {
                resolver.delete(itemUri, null, null);
                throw writeErr;
            }

            ContentValues doneValues = new ContentValues();
            doneValues.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(itemUri, doneValues, null, null);
            return new SavedMediaResult(displayFolder, itemUri.toString(), mime);
        }

        // Legacy Android 7-9 fallback (app-scoped external Downloads folder, zero permissions required)
        File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Crevo AI");
        if (!dir.exists()) dir.mkdirs();
        File outFile = new File(dir, safeName);
        try (OutputStream out = new FileOutputStream(outFile)) {
            byte[] buf = new byte[16384];
            int read;
            while ((read = in.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            out.flush();
        }
        MediaScannerConnection.scanFile(this, new String[]{outFile.getAbsolutePath()}, new String[]{mime}, null);
        return new SavedMediaResult("Crevo AI Downloads", "", mime);
    }

    private void dispatchDownloadResult(String requestId, boolean ok, String folder, String uri, String mime, String error) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        try {
            JSONObject payload = new JSONObject();
            payload.put("requestId", requestId);
            payload.put("ok", ok);
            if (folder != null) payload.put("folder", folder);
            if (uri != null) payload.put("uri", uri);
            if (mime != null) payload.put("mime", mime);
            if (error != null) payload.put("error", error);
            final String js = "try { window.dispatchEvent(new CustomEvent('crevo:native-download', { detail: "
                    + payload.toString() + " })); } catch(e) {}";
            getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
        } catch (Exception ignored) {
            // ignore JSON errors
        }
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
