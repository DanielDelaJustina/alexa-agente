package br.casa.ponte.whats;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.core.app.NotificationManagerCompat;

import com.google.firebase.messaging.FirebaseMessaging;

/** Tela única: mostra o que falta permitir e o diário do app. */
public class Principal extends Activity {
    private TextView estado;
    private TextView diario;

    @Override
    protected void onCreate(Bundle salvo) {
        super.onCreate(salvo);
        LinearLayout tela = new LinearLayout(this);
        tela.setOrientation(LinearLayout.VERTICAL);
        int m = (int) (16 * getResources().getDisplayMetrics().density);
        tela.setPadding(m, m * 2, m, m);

        estado = new TextView(this);
        estado.setTextSize(16);
        tela.addView(estado);

        tela.addView(botao("1. Permitir acesso às notificações", () -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))));
        tela.addView(botao("2. Tirar restrição de bateria", () -> {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
            startActivity(i);
        }));
        tela.addView(botao("3. Registrar no servidor", () -> FirebaseMessaging.getInstance().getToken()
                .addOnSuccessListener(t -> Mensageiro.registrar(this, t))
                .addOnFailureListener(e -> Registro.anotar(this, "Firebase falhou: " + e.getClass().getSimpleName()))));
        tela.addView(botao("Atualizar", this::atualizar));

        diario = new TextView(this);
        diario.setTextSize(13);
        diario.setPadding(0, m, 0, 0);
        ScrollView rolagem = new ScrollView(this);
        rolagem.addView(diario);
        tela.addView(rolagem, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(tela);
    }

    private Button botao(String texto, Runnable acao) {
        Button b = new Button(this);
        b.setText(texto);
        b.setAllCaps(false);
        b.setOnClickListener(v -> acao.run());
        return b;
    }

    @Override
    protected void onResume() {
        super.onResume();
        atualizar();
    }

    private void atualizar() {
        boolean acesso = NotificationManagerCompat.getEnabledListenerPackages(this).contains(getPackageName());
        boolean bateria = ((PowerManager) getSystemService(POWER_SERVICE)).isIgnoringBatteryOptimizations(getPackageName());
        estado.setText("Acesso às notificações: " + (acesso ? "ok" : "FALTA") + "\n"
                + "Bateria sem restrição: " + (bateria ? "ok" : "FALTA") + "\n"
                + "Conversas que dá para responder agora: " + Ouvinte.conversasGuardadas().size() + "\n"
                + "No POCO, também: Configurações > Apps > Ponte WhatsApp > Início automático: ligado.");
        diario.setText(Registro.ler(this));
    }
}
