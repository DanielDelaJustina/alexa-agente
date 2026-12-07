// Fala com a TV Samsung (Tizen, 2016 em diante) pela rede da casa.
import dgram from "node:dgram";
import os from "node:os";
import WebSocket from "ws";

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const NOME = "Alexa agente";

// Os números mudam com o ano e o país. A ponte só abre o que a própria TV diz ter instalado com esse nome.
export const APPS = {
  netflix: { ids: ["11101200001", "3201907018807"], nome: /netflix/i },
  youtube: { ids: ["111299001912"], nome: /youtube/i },
  prime_video: { ids: ["3201512006785", "3201910019365"], nome: /prime|amazon/i },
  disney: { ids: ["3201901017640", "3202009021709", "3202204027038", "MCmYXNxgcu.DisneyPlus"], nome: /disney/i },
  max: { ids: ["3202301029760", "3201601007230"], nome: /hbo|max/i },
  globoplay: { ids: ["3201908019022"], nome: /globo/i },
  spotify: { ids: ["3201606009684"], nome: /spotify/i },
};

const TECLAS = { mudo: "KEY_MUTE", pausar: "KEY_PAUSE", continuar: "KEY_PLAY", inicio: "KEY_HOME", voltar: "KEY_RETURN", confirmar: "KEY_ENTER" };

export class SemPareamento extends Error {}

export function pacoteMagico(mac) {
  const bytes = Buffer.from(mac.replace(/[^0-9a-f]/gi, ""), "hex");
  if (bytes.length !== 6) throw new Error("MAC inválido");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(bytes)]);
}

function acordarPelaRede(mac, ip) {
  return new Promise((pronto) => {
    const s = dgram.createSocket("udp4"), pacote = pacoteMagico(mac);
    const destinos = [...new Set(["255.255.255.255", ip.replace(/\d+$/, "255"), ip])];
    s.on("error", () => { s.close(); pronto(); });
    s.bind(() => {
      s.setBroadcast(true);
      let faltam = destinos.length;
      for (const d of destinos) s.send(pacote, 9, d, () => { if (--faltam === 0) { s.close(); pronto(); } });
    });
  });
}

async function lerInfo(ip, { porta = 8001, prazo = 1500 } = {}) {
  const r = await fetch(`http://${ip}:${porta}/api/v2/`, { signal: AbortSignal.timeout(prazo) });
  if (!r.ok) throw new Error(`TV: ${r.status}`);
  const { device } = await r.json();
  if (!/samsung/i.test(device?.type ?? "")) throw new Error("não é uma TV Samsung");
  return device;
}

// Procura TVs Samsung na rede. No Android a lista de interfaces pode vir vazia; aí vale a faixa do último IP conhecido.
export async function procurar(ipConhecido) {
  let locais = [];
  try { locais = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === "IPv4" && !i.internal).map((i) => i.address); } catch { /* Android */ }
  const ips = [...(ipConhecido ? [ipConhecido] : []), ...locais].filter((ip) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip));
  const achadas = [];
  for (const faixa of new Set(ips.map((ip) => ip.replace(/\d+$/, "")))) {
    await Promise.all(Array.from({ length: 254 }, async (_, i) => {
      try { achadas.push({ ...await lerInfo(faixa + (i + 1), { prazo: 4000 }), ip: faixa + (i + 1) }); } catch { /* não é a TV */ }
    }));
  }
  return achadas;
}

export class Tv {
  #config; #salvar; #portas; #passo; #acordar;
  // config: { ip, mac, id, token }
  constructor(config, { salvar = () => {}, portas = { http: 8001, ws: 8002, seguro: true }, passo = 1000, acordar = acordarPelaRede } = {}) {
    this.#config = config; this.#salvar = salvar; this.#portas = portas; this.#passo = passo; this.#acordar = acordar;
  }

  async estado() {
    try {
      const d = await lerInfo(this.#config.ip, { porta: this.#portas.http });
      if (this.#config.id && d.id !== this.#config.id) return "fora"; // outro aparelho pegou o IP
      return !d.PowerState || d.PowerState === "on" ? "ligada" : "espera";
    } catch { return "fora"; }
  }

  // O roteador pode ter dado outro IP à TV.
  async reencontrar() {
    const tv = (await procurar(this.#config.ip)).find((t) => t.id === this.#config.id);
    if (!tv || tv.ip === this.#config.ip) return false;
    this.#config.ip = tv.ip;
    await this.#salvar(this.#config);
    return true;
  }

  // Abre o canal do controle remoto. Na primeira vez a TV pergunta na tela se permite.
  #conectar(prazo = 4000) {
    const { ws: porta, seguro } = this.#portas;
    const nome = encodeURIComponent(Buffer.from(NOME).toString("base64"));
    const token = this.#config.token ? `&token=${encodeURIComponent(this.#config.token)}` : "";
    const url = `${seguro ? "wss" : "ws"}://${this.#config.ip}:${porta}/api/v2/channels/samsung.remote.control?name=${nome}${token}`;
    return new Promise((ok, falhou) => {
      const s = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: 4000 }); // a TV assina o próprio certificado
      const fim = setTimeout(() => { falhou(new Error("a TV não respondeu ao controle")); s.terminate(); }, prazo);
      s.on("error", (e) => { clearTimeout(fim); falhou(e); });
      s.on("close", () => { clearTimeout(fim); falhou(new Error("a TV fechou a conexão")); });
      s.on("message", async (dados) => {
        let m;
        try { m = JSON.parse(dados); } catch { return; }
        if (m.event === "ms.channel.connect") {
          clearTimeout(fim);
          const novo = m.data?.token;
          if (novo && String(novo) !== this.#config.token) { this.#config.token = String(novo); await this.#salvar(this.#config); }
          ok(s);
        } else if (m.event === "ms.channel.unauthorized" || m.event === "ms.channel.timeOut") {
          clearTimeout(fim);
          falhou(new SemPareamento("a TV não autorizou"));
          s.terminate();
        }
      });
    });
  }

  async parear() {
    (await this.#conectar(45_000)).close();
    return !!this.#config.token;
  }

  async #teclas(lista) {
    const s = await this.#conectar();
    try {
      for (const t of lista) {
        s.send(JSON.stringify({ method: "ms.remote.control", params: { Cmd: "Click", DataOfCmd: t, Option: "false", TypeOfRemote: "SendRemoteKey" } }));
        await dormir(150);
      }
    } finally { s.close(); }
  }

  async ligar() {
    let apertou = false;
    for (let i = 0; i < 20; i++) {
      const e = await this.estado();
      if (e === "ligada") return true;
      // Em espera ela já ouve o controle; um toque só, porque a tecla liga e desliga.
      if (e === "espera" && !apertou && i > 0) apertou = await this.#teclas(["KEY_POWER"]).then(() => true, () => false);
      if (e === "fora" || i === 0) await this.#acordar(this.#config.mac, this.#config.ip);
      if (i === 8 && e === "fora") await this.reencontrar();
      await dormir(this.#passo);
    }
    return false;
  }

  async desligar() {
    if (await this.estado() !== "ligada") return;
    await this.#teclas(["KEY_POWER"]);
  }

  #aplicativo(id, opcoes = {}) {
    return fetch(`http://${this.#config.ip}:${this.#portas.http}/api/v2/applications/${id}`, { ...opcoes, signal: AbortSignal.timeout(4000) });
  }

  // Qual dos números conhecidos esta TV tem instalado.
  async achar(app) {
    for (const id of APPS[app].ids) {
      const r = await this.#aplicativo(id);
      if (!r.ok) continue;
      const { name = "" } = await r.json().catch(() => ({}));
      if (APPS[app].nome.test(name)) return { id, nome: name };
    }
    return null;
  }

  async abrir(app) {
    const achado = await this.achar(app);
    if (!achado) return false;
    const r = await this.#aplicativo(achado.id, { method: "POST" });
    if (!r.ok) throw new Error(`abrir: ${r.status}`);
    return true;
  }

  async tecla(acao, vezes = 1) {
    if (acao === "aumentar_volume") return this.#teclas(Array(vezes).fill("KEY_VOLUP"));
    if (acao === "diminuir_volume") return this.#teclas(Array(vezes).fill("KEY_VOLDOWN"));
    if (!TECLAS[acao]) throw new Error("ação desconhecida");
    return this.#teclas([TECLAS[acao]]);
  }
}
