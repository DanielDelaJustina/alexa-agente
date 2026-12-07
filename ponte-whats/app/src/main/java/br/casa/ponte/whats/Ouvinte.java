package br.casa.ponte.whats;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Lê as notificações do WhatsApp (as dos outros apps são ignoradas na hora), manda o texto para o
 * servidor e guarda o botão "Responder" de cada conversa, para o servidor poder responder depois.
 */
public class Ouvinte extends NotificationListenerService {
    private static final String WHATSAPP = "com.whatsapp";
    private static final long DIA = 24L * 60 * 60 * 1000;

    /** Botão "Responder" de cada conversa. Some se o app ou o celular reiniciar. */
    private static final Map<String, Guardada> RESPOSTAS = new ConcurrentHashMap<>();
    /** Mensagens já mandadas ao servidor (a mesma notificação volta a cada mensagem nova). */
    private static final LinkedHashSet<String> VISTAS = new LinkedHashSet<>();

    private static final class Guardada {
        final Notification.Action acao;
        final long quando;
        Guardada(Notification.Action acao, long quando) { this.acao = acao; this.quando = quando; }
    }

    @Override
    public void onListenerConnected() {
        Registro.anotar(this, "acesso às notificações ativo");
        try {
            for (StatusBarNotification sbn : getActiveNotifications()) processar(sbn);
        } catch (Exception ignorado) { /* sem notificações ativas */ }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        processar(sbn);
    }

    private void processar(StatusBarNotification sbn) {
        if (!WHATSAPP.equals(sbn.getPackageName())) return; // as dos outros apps não saem daqui
        Notification n = sbn.getNotification();
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return; // "5 mensagens de 2 conversas"
        Bundle extras = n.extras;
        NotificationCompat.MessagingStyle estilo = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n);

        String conversa;
        boolean grupo = false;
        JSONArray novas = new JSONArray();
        if (estilo != null) {
            CharSequence titulo = estilo.getConversationTitle() != null ? estilo.getConversationTitle() : extras.getCharSequence(Notification.EXTRA_TITLE);
            conversa = limparTitulo(titulo);
            grupo = estilo.isGroupConversation();
            CharSequence eu = estilo.getUser() != null ? estilo.getUser().getName() : null;
            for (NotificationCompat.MessagingStyle.Message m : estilo.getMessages()) {
                Person p = m.getPerson();
                if (p == null || p.getName() == null) continue; // sem remetente: é mensagem do próprio dono
                if (eu != null && eu.toString().equals(p.getName().toString())) continue;
                adicionar(novas, conversa, grupo, p.getName().toString(), m.getText(), m.getTimestamp());
            }
        } else {
            conversa = limparTitulo(extras.getCharSequence(Notification.EXTRA_TITLE));
            adicionar(novas, conversa, false, conversa, extras.getCharSequence(Notification.EXTRA_TEXT), sbn.getPostTime());
        }
        if (conversa.isEmpty() || conversa.equalsIgnoreCase("WhatsApp")) return;

        if (n.actions != null) {
            for (Notification.Action a : n.actions) {
                RemoteInput[] r = a.getRemoteInputs();
                if (r != null && r.length > 0) RESPOSTAS.put(conversa, new Guardada(a, System.currentTimeMillis()));
            }
        }
        if (novas.length() == 0) return;
        enviar(this, novas, grupo ? "mensagem de grupo" : "mensagem");
    }

    private static String limparTitulo(CharSequence t) {
        if (t == null) return "";
        return t.toString().replaceAll("\\s*\\(\\d+ mensage(m|ns)\\)$", "").trim();
    }

    private static void adicionar(JSONArray lista, String conversa, boolean grupo, String de, CharSequence texto, long quando) {
        if (texto == null || texto.length() == 0) return;
        String id = conversa + "|" + de + "|" + quando + "|" + texto;
        synchronized (VISTAS) {
            if (!VISTAS.add(id)) return;
            while (VISTAS.size() > 400) {
                Iterator<String> i = VISTAS.iterator();
                i.next();
                i.remove();
            }
        }
        try {
            lista.put(new JSONObject().put("conversa", conversa).put("grupo", grupo).put("de", de).put("texto", texto.toString()).put("quando", quando));
        } catch (Exception ignorado) { /* campo inválido */ }
    }

    static JSONArray respondiveis() {
        long corte = System.currentTimeMillis() - DIA;
        RESPOSTAS.values().removeIf(g -> g.quando < corte);
        return new JSONArray(new ArrayList<>(RESPOSTAS.keySet()));
    }

    static void enviar(Context c, JSONArray mensagens, String rotulo) {
        Context app = c.getApplicationContext();
        Rede.FILA.execute(() -> {
            try {
                int codigo = Rede.post("/whats/mensagens", new JSONObject().put("mensagens", mensagens).put("respondiveis", respondiveis()));
                Registro.anotar(app, rotulo + " → servidor: " + (codigo == 200 ? "ok" : "falhou (" + codigo + ")"));
            } catch (Exception e) {
                Registro.anotar(app, "erro ao enviar: " + e.getClass().getSimpleName());
            }
        });
    }

    /** Responde pela notificação guardada. Devolve "enviado", "sem_conversa" ou "erro". */
    static String responder(Context c, String conversa, String texto) {
        Guardada g = RESPOSTAS.get(conversa);
        if (g == null) return "sem_conversa";
        RemoteInput[] entradas = g.acao.getRemoteInputs();
        Intent intent = new Intent();
        Bundle valores = new Bundle();
        for (RemoteInput r : entradas) valores.putCharSequence(r.getResultKey(), texto);
        RemoteInput.addResultsToIntent(entradas, intent, valores);
        try {
            g.acao.actionIntent.send(c, 0, intent);
            return "enviado";
        } catch (PendingIntent.CanceledException e) {
            RESPOSTAS.remove(conversa); // o WhatsApp não aceita mais esse botão
            return "sem_conversa";
        } catch (Exception e) {
            return "erro";
        }
    }

    static List<String> conversasGuardadas() {
        return new ArrayList<>(RESPOSTAS.keySet());
    }
}
