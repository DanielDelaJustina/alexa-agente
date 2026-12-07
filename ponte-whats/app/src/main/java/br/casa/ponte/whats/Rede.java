package br.casa.ponte.whats;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Fala com o servidor da skill. Toda chamada leva a chave do app. */
final class Rede {
    private Rede() {}

    static final ExecutorService FILA = Executors.newSingleThreadExecutor();

    /** Devolve o código HTTP, ou -1 se nem chegou ao servidor. Chame fora da linha principal. */
    static int post(String caminho, JSONObject corpo) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(BuildConfig.SERVIDOR + caminho).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("content-type", "application/json; charset=utf-8");
            c.setRequestProperty("x-chave", BuildConfig.CHAVE);
            try (OutputStream s = c.getOutputStream()) {
                s.write(corpo.toString().getBytes(StandardCharsets.UTF_8));
            }
            return c.getResponseCode();
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
