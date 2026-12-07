package br.casa.ponte.whats;

import android.content.Context;
import android.content.SharedPreferences;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Diário curto do que o app fez, para mostrar na tela. Nunca guarda o texto das mensagens. */
final class Registro {
    private Registro() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("registro", Context.MODE_PRIVATE);
    }

    static synchronized void anotar(Context c, String evento) {
        String hora = new SimpleDateFormat("dd/MM HH:mm:ss", Locale.ROOT).format(new Date());
        String antigo = prefs(c).getString("linhas", "");
        String novo = hora + "  " + evento + "\n" + antigo;
        String[] linhas = novo.split("\n");
        StringBuilder corte = new StringBuilder();
        for (int i = 0; i < Math.min(linhas.length, 40); i++) corte.append(linhas[i]).append('\n');
        prefs(c).edit().putString("linhas", corte.toString()).apply();
    }

    static String ler(Context c) {
        return prefs(c).getString("linhas", "(nada ainda)");
    }
}
