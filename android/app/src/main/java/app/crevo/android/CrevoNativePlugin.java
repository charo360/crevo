package app.crevo.android;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

@CapacitorPlugin(name = "CrevoNative")
public class CrevoNativePlugin extends Plugin {

    public static class SavedMediaResult {
        public final String folder;
        public final String uri;
        public final String mime;

        public SavedMediaResult(String folder, String uri, String mime) {
            this.folder = folder;
            this.uri = uri;
            this.mime = mime;
        }
    }

    @PluginMethod
    public void saveUrl(PluginCall call) {
        String urlString = call.getString("url", "");
        String filename = call.getString("filename", "crevo-file.png");
        String mimeType = call.getString("mimeType", "");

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
                    SavedMediaResult saved = saveStreamToMediaStore(getContext(), in, filename, resolvedMime);
                    JSObject ret = new JSObject();
                    ret.put("folder", saved.folder);
                    ret.put("uri", saved.uri);
                    ret.put("mime", saved.mime);
                    call.resolve(ret);
                }
            } catch (Exception ex) {
                call.reject(ex.getMessage() != null ? ex.getMessage() : "Download failed");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void saveBase64(PluginCall call) {
        String base64Data = call.getString("base64", "");
        String filename = call.getString("filename", "crevo-file.png");
        String mimeType = call.getString("mimeType", "");

        new Thread(() -> {
            try {
                if (base64Data == null || base64Data.isEmpty()) {
                    throw new IOException("Empty file data");
                }
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                try (InputStream in = new ByteArrayInputStream(bytes)) {
                    SavedMediaResult saved = saveStreamToMediaStore(getContext(), in, filename, mimeType);
                    JSObject ret = new JSObject();
                    ret.put("folder", saved.folder);
                    ret.put("uri", saved.uri);
                    ret.put("mime", saved.mime);
                    call.resolve(ret);
                }
            } catch (Exception ex) {
                call.reject(ex.getMessage() != null ? ex.getMessage() : "Save failed");
            }
        }).start();
    }

    @PluginMethod
    public void openSavedFile(PluginCall call) {
        String contentUri = call.getString("uri", "");
        String mimeType = call.getString("mimeType", "image/*");

        getActivity().runOnUiThread(() -> {
            try {
                if (contentUri != null && !contentUri.trim().isEmpty()) {
                    Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                    String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty()) ? mimeType : "image/*";
                    viewIntent.setDataAndType(Uri.parse(contentUri), resolvedMime);
                    viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(viewIntent);
                    call.resolve();
                    return;
                }
            } catch (Exception ignored) {
                // Fall through to opening Gallery directly
            }
            try {
                Intent galleryIntent = new Intent(Intent.ACTION_VIEW, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
                galleryIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(galleryIntent);
                call.resolve();
            } catch (Exception ex) {
                Toast.makeText(getContext(), "Open Gallery → Crevo AI album", Toast.LENGTH_SHORT).show();
                call.resolve();
            }
        });
    }

    @PluginMethod
    public void reloadFresh(PluginCall call) {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.post(() -> {
                webView.clearCache(true);
                webView.reload();
            });
        }
        call.resolve();
    }

    private static String sanitizeFileName(String rawName, String mime) {
        String base = (rawName == null ? "" : rawName).replaceAll("[^a-zA-Z0-9._-]", "_");
        if (base.isEmpty()) {
            String ext = mime.startsWith("video/") ? ".mp4" : mime.startsWith("text/") ? ".txt" : ".png";
            base = "crevo-" + System.currentTimeMillis() + ext;
        }
        return base;
    }

    private static String inferMimeType(String rawMime, String filename) {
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

    public static SavedMediaResult saveStreamToMediaStore(
            Context context,
            InputStream in,
            String rawFilename,
            String rawMime
    ) throws IOException {
        String mime = inferMimeType(rawMime, rawFilename);
        String safeName = sanitizeFileName(rawFilename, mime);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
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
        File dir = new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Crevo AI");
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
        MediaScannerConnection.scanFile(context, new String[]{outFile.getAbsolutePath()}, new String[]{mime}, null);
        return new SavedMediaResult("Crevo AI Downloads", "", mime);
    }
}
