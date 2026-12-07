// Gera skill/modelo-pt-BR.json, que é colado em Build > Interaction Model > JSON Editor.
import { writeFileSync } from "node:fs";
import { PALAVRAS } from "../servidor/palavras.js";

const NOME = "minha inteligência"; // a skill abre com "Alexa, abrir minha inteligência"
const campo = (samples) => ({ name: "fala", type: "AMAZON.SearchQuery", ...(samples && { samples }) });

const intents = [
  ...["CancelIntent", "HelpIntent", "StopIntent", "FallbackIntent", "NavigateHomeIntent"]
    .map((n) => ({ name: `AMAZON.${n}`, samples: [] })),
  // Conversa: o servidor pede o campo "fala" e a resposta inteira cai nele, sem palavra de apoio.
  { name: "FalaIntent", slots: [campo(["{fala}"])], samples: ["pergunta {fala}", "eu quero saber {fala}", "me diga {fala}", "me fala {fala}"] },
  ...Object.entries(PALAVRAS).map(([chave, palavra]) => ({
    name: `Fala${chave}`, slots: [campo()], samples: [`${palavra} {fala}`],
  })),
];

const modelo = {
  interactionModel: {
    languageModel: { invocationName: NOME, intents, types: [] },
    dialog: {
      delegationStrategy: "SKILL_RESPONSE",
      intents: [{
        name: "FalaIntent", confirmationRequired: false, prompts: {},
        slots: [{ name: "fala", type: "AMAZON.SearchQuery", confirmationRequired: false, elicitationRequired: true, prompts: { elicitation: "Elicit.Fala" } }],
      }],
    },
    prompts: [{ id: "Elicit.Fala", variations: [{ type: "PlainText", value: "Pode falar." }] }],
  },
};

writeFileSync(new URL("./modelo-pt-BR.json", import.meta.url), JSON.stringify(modelo, null, 2) + "\n");
console.log(`modelo-pt-BR.json: "${NOME}", ${intents.length} intenções`);
