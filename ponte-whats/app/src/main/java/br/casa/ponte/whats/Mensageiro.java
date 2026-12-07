package br.casa.ponte.whats;

import androidx.annotation.NonNull;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONObject;

import java.util.Map;

/** Pedidos do servidor (chegam pelo Firebase, mesmo com o celular bloqueado). */
public class Mensageiro extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage mensagem) {
        Map<String, String> d = mensagem.getData();
        if (!"responder".equals(d.get("tipo"))) return;
        String id = d.get("id");
        String conversa = d.get("conversa");
        String texto = d.get("texto");
        if (id == null || conversa == null || texto == null || !id.matches("[0-9a-f-]{36}")) return;
        String estado = Ouvinte.responder(this, conversa, texto);
        Registro.anotar(this, "resposta pedida pela Alexa: " + estado);
        try {
            Rede.post("/whats/resultado/" + id, new JSONObject().put("estado", estado));
        } catch (Exception ignorado) { /* o servidor avisa que não houve confirmação */ }
    }

    @Override
    public void onNewToken(@NonNull String token) {
        registrar(this, token);
    }

    static void registrar(android.content.Context c, String token) {
        android.content.Context app = c.getApplicationContext();
        Rede.FILA.execute(() -> {
            try {
                int codigo = Rede.post("/whats/aparelho", new JSONObject().put("token", token));
                Registro.anotar(app, "registro no servidor: " + (codigo == 204 ? "ok" : "falhou (" + codigo + ")"));
            } catch (Exception e) {
                Registro.anotar(app, "registro falhou");
            }
        });
    }
}
