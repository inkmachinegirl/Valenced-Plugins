package dev.ketsuyumi.xfollowers;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Set;

/**
 * x.com in a WebView (you log in there, so requests go out as you, like in the browser) with
 * assets/sorter.js running in its pages. The "Followers" button opens the script's list.
 */
public class MainActivity extends Activity {
    private static final String TAG = "FollowerSorter";
    private static final String HOME = "https://x.com/home";

    private WebView web;
    private Button button;
    private String script = "";
    /** The script is added before each x.com page's own code runs (needed to see its requests). */
    private boolean atDocumentStart;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        script = asset("sorter.js");

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        button = new Button(this);
        button.setText("Followers");
        button.setAllCaps(false);
        button.setTextColor(Color.WHITE);
        button.setTextSize(15);
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(Color.parseColor("#1D9BF0"));
        pill.setCornerRadius(dp(28));
        button.setBackground(pill);
        button.setElevation(dp(6));
        button.setPadding(dp(22), 0, dp(22), 0);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-2, dp(52), Gravity.BOTTOM | Gravity.END);
        lp.setMargins(0, 0, dp(16), dp(84));
        root.addView(button, lp);
        button.setOnClickListener(v -> openList());

        // Android 15 draws under the status and navigation bars: keep the page clear of them
        // (and of the keyboard).
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int top, bottom, left, right;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                top = i.top; bottom = i.bottom; left = i.left; right = i.right;
            } else {
                top = insets.getSystemWindowInsetTop(); bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft(); right = insets.getSystemWindowInsetRight();
            }
            v.setPadding(left, top, right, bottom);
            return insets;
        });
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        // Look like Chrome rather than an in-app WebView.
        s.setUserAgentString(s.getUserAgentString().replace("; wv)", ")").replaceAll("Version/\\d+\\.\\d+ ", ""));
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new Bridge(), "XFS");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(web, script,
                        Set.of("https://x.com", "https://twitter.com", "https://mobile.x.com", "https://mobile.twitter.com"));
                atDocumentStart = true;
            } catch (Exception e) {
                Log.w(TAG, "document-start script unavailable", e);
            }
        }

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (isX(u)) return false;
                // Anything else (links in bios, etc.) opens in the browser.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!atDocumentStart && isX(Uri.parse(url))) view.evaluateJavascript(script, null);
                CookieManager.getInstance().flush();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int progress) {
                // Without document-start scripts: add it as early as possible.
                String url = view.getUrl();
                if (!atDocumentStart && progress >= 10 && url != null && isX(Uri.parse(url))) view.evaluateJavascript(script, null);
            }
        });

        if (saved != null) web.restoreState(saved);
        else web.loadUrl(loggedIn() ? HOME : "https://x.com/i/flow/login");
    }

    private void openList() {
        if (!isX(Uri.parse(String.valueOf(web.getUrl())))) {
            web.loadUrl(HOME);
            return;
        }
        // Add the script if this page doesn't have it yet, then open the list.
        web.evaluateJavascript("(function(){" + "if(!window.__xfs){" + script + "}" + "window.__xfs&&window.__xfs.open();})()", null);
    }

    private static boolean isX(Uri u) {
        String h = u == null ? null : u.getHost();
        if (h == null) return false;
        return "https".equals(u.getScheme()) && (h.equals("x.com") || h.endsWith(".x.com") || h.equals("twitter.com") || h.endsWith(".twitter.com"));
    }

    private boolean loggedIn() {
        String c = CookieManager.getInstance().getCookie("https://x.com");
        return c != null && c.contains("twid=");
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.__xfs?window.__xfs.back():false", v -> {
            if ("true".equals(v)) return;
            if (web.canGoBack()) web.goBack();
            else MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private String asset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[16384];
            int n;
            while ((n = in.read(b)) > 0) out.write(b, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            Log.e(TAG, "no " + name, e);
            return "";
        }
    }

    /**
     * What the script can ask the app for. It's reachable by anything the WebView shows, so it
     * hands out only the two cookies the script needs (your user id and the request token), never
     * the login one, and only reads and writes its own files.
     */
    private class Bridge {
        @JavascriptInterface
        public String cookie(String name) {
            if (!"twid".equals(name) && !"ct0".equals(name)) return "";
            String all = CookieManager.getInstance().getCookie("https://x.com");
            if (all == null) return "";
            for (String part : all.split(";\\s*")) {
                int eq = part.indexOf('=');
                if (eq > 0 && part.substring(0, eq).equals(name)) return part.substring(eq + 1);
            }
            return "";
        }

        private File file(String key) {
            if (key == null || !key.matches("[a-z]+-\\d{1,25}")) return null;
            return new File(getFilesDir(), key + ".json");
        }

        @JavascriptInterface
        public void save(String key, String text) {
            File f = file(key);
            if (f == null || text == null) return;
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            } catch (Exception e) {
                Log.w(TAG, "save " + key, e);
                return;
            }
            if (!tmp.renameTo(f)) Log.w(TAG, "save " + key + ": rename failed");
        }

        @JavascriptInterface
        public String load(String key) {
            File f = file(key);
            if (f == null || !f.exists()) return "";
            try {
                return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void overlay(boolean open) {
            runOnUiThread(() -> button.setVisibility(open ? View.GONE : View.VISIBLE));
        }

        /** Keeps the screen on while a load or block run is going (it stops if the phone sleeps). */
        @JavascriptInterface
        public void awake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void log(String text) {
            Log.d(TAG, String.valueOf(text));
        }
    }
}
