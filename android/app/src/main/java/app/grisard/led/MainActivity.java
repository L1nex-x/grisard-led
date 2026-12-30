package app.grisard.led;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.Arrays;

public class MainActivity extends BridgeActivity {

    private PermissionRequest pendingAudioPermissionRequest;
    private ActivityResultLauncher<String> audioPermissionLauncher;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Регистрируем нативные плагины ядра v1.6.0 ДО super.onCreate(...)
        registerPlugin(NativeLedPlugin.class);
        registerPlugin(SystemAudioPlugin.class);

        audioPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            (Boolean granted) -> {
                PermissionRequest req = pendingAudioPermissionRequest;
                pendingAudioPermissionRequest = null;
                if (req == null) return;
                runOnUiThread(() -> {
                    if (Boolean.TRUE.equals(granted)) {
                        req.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                    } else {
                        req.deny();
                    }
                });
            }
        );

        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        configureWebViewAudioSupport();
    }

    @Override
    public void onStart() {
        super.onStart();
        configureWebViewAudioSupport();
    }

    /**
     * Пока активен LedBackgroundService (Музыка, Микрофон, Динамика, Таймер),
     * не даём Android замораживать таймеры и JS-очередь WebView в фоне.
     * В покое возвращается 100% стандартное энергосберегающее поведение Android.
     */
    @Override
    public void onPause() {
        super.onPause();
        keepWebViewTimersAliveIfBackgroundActive();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebViewTimersAliveIfBackgroundActive();
    }

    private void keepWebViewTimersAliveIfBackgroundActive() {
        if (!LedBackgroundService.isRunning()) return;
        if (getBridge() == null) return;
        final WebView webView = getBridge().getWebView();
        if (webView == null) return;
        webView.onResume();
        webView.resumeTimers();
        // На ряде прошивок (MIUI/HyperOS/OneUI) система повторно паузит WebView через ~50–120 мс после onStop
        webView.postDelayed(
            () -> {
                if (!LedBackgroundService.isRunning()) return;
                try {
                    webView.onResume();
                    webView.resumeTimers();
                } catch (Exception ignored) {
                    // ignore
                }
            },
            150L
        );
    }

    /**
     * Гарантирует работу резервного микрофона getUserMedia({ audio: true }) внутри Android WebView:
     * перехватывает RESOURCE_AUDIO_CAPTURE, запрашивает runtime RECORD_AUDIO и сверяет локальный origin.
     */
    private void configureWebViewAudioSupport() {
        if (getBridge() == null || getBridge().getWebView() == null) return;

        WebSettings settings = getBridge().getWebView().getSettings();
        settings.setMediaPlaybackRequiresUserGesture(false);

        getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null || request.getResources() == null) {
                    super.onPermissionRequest(request);
                    return;
                }

                boolean wantsAudio = Arrays.asList(request.getResources())
                    .contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);

                if (!wantsAudio) {
                    super.onPermissionRequest(request);
                    return;
                }

                Uri origin = request.getOrigin();
                Uri localUri = Uri.parse(getBridge().getLocalUrl());
                boolean trustedOrigin = origin != null
                    && localUri.getScheme() != null
                    && localUri.getHost() != null
                    && localUri.getScheme().equalsIgnoreCase(origin.getScheme())
                    && localUri.getHost().equalsIgnoreCase(origin.getHost());

                if (!trustedOrigin) {
                    request.deny();
                    return;
                }

                boolean alreadyGranted = ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED;

                if (alreadyGranted) {
                    runOnUiThread(() ->
                        request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE })
                    );
                } else {
                    if (pendingAudioPermissionRequest != null) {
                        pendingAudioPermissionRequest.deny();
                    }
                    pendingAudioPermissionRequest = request;
                    audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
                }
            }
        });
    }
}
