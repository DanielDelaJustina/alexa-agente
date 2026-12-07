# Alexa + agente de IA

Uma skill **privada** da Alexa, em português, ligada a um agente com o Claude. Funciona num Echo Dot comum. Ela conversa, pesquisa na web, tem memória, lê e envia e-mails, cuida da agenda e lê e responde mensagens de WhatsApp que chegam ao celular.

Este é um projeto pessoal: uma casa, um dono. O código está aberto como referência. A skill não está na loja da Alexa e não foi pensada para várias contas.

## O que ela faz

| Pedido | Como |
|---|---|
| Perguntas em geral, notícias do momento | Claude Haiku. A busca na web é usada só quando precisa |
| "Vai chover amanhã?" / "Quais as notícias?" | Open-Meteo e Agência Brasil, fontes gratuitas, em vez da busca paga |
| "Sábado vem visita aqui em casa" | Memória no Firestore. O agente anota sozinho o que vai importar, com validade, e esquece quando passa |
| Saber quem está falando | Perfil de voz da própria Alexa ("Skill Personalization"), ligado a um nome na primeira conversa |
| "Tenho e-mail novo?" / "O que tenho amanhã?" | Gmail e Google Agenda, atrás de um PIN falado |
| "Marca dentista sexta às 14h" / "Manda um e-mail pro João" | O agente só **propõe**. O código lê a proposta em voz alta e só executa depois do "sim" |
| "Tem mensagem no WhatsApp?" / "Responde que chego às 8" | App Android próprio que lê as notificações do WhatsApp e responde por elas, com o celular bloqueado |
| Dias úteis às 9h | Rotina da Alexa abre a skill, e o agente já começa com o resumo do dia |

## Arquitetura

```mermaid
flowchart LR
  echo[Echo Dot] -->|voz| alexa[Alexa Skills Kit<br/>skill privada pt-BR]
  alexa -->|HTTPS assinado pela Amazon| run[Cloud Run<br/>servidor/]
  run --> claude[Claude API<br/>Haiku + ferramentas]
  run --> fs[(Firestore<br/>memória, vozes, WhatsApp 24 h)]
  run --> sm[Secret Manager]
  run --> google[Gmail e Agenda]
  run --> gratis[Open-Meteo<br/>Agência Brasil]
  run -->|FCM alta prioridade| fcm[Firebase Cloud Messaging]
  fcm --> app[App Android<br/>ponte-whats/]
  app -->|texto das notificações| run
  app -->|responde pela notificação| wa[WhatsApp no celular]
```

| Pasta | O quê |
|---|---|
| `servidor/` | Cloud Run function em Node 22: recebe a Alexa, conversa com o Claude e executa as ferramentas |
| `ponte-whats/` | App Android em Java: lê as notificações do WhatsApp e responde por elas |
| `ponte-tv/` | Ponte local para TV Samsung (Tizen). Programada e testada com TV simulada, **não publicada** |
| `skill/` | Gera o modelo de interação pt-BR da skill |
| `infra/` | Scripts para criar o projeto, o disjuntor de gastos, os segredos e publicar |

## Decisões que valem mais que o código

- **O limite de cerca de 8 segundos da Alexa.** Se o agente demora, a resposta continua sendo preparada e é entregue na fala seguinte ("Ainda estou pesquisando, quer que eu continue?"). A fala livre usa `Dialog.ElicitSlot` com `AMAZON.SearchQuery`.
- **O modelo não executa ações sensíveis.** E-mail, evento e mensagem viram uma proposta. O texto lido para a pessoa sai do código, não do modelo, e é exatamente o que será enviado.
- **Texto de terceiros é dado, não instrução.** Depois de ler e-mail, agenda ou WhatsApp, o resto do turno roda com `tool_choice: none`. Depois de uma busca na web, memória, envio e controle de aparelhos ficam bloqueados no mesmo turno. É uma defesa simples contra prompt injection.
- **PIN falado, conferido no código.** Ele nunca chega ao modelo nem ao log, e bloqueia depois de 10 erros por dia.
- **Destinatário de e-mail só entre quem já trocou mensagem com o dono.** Endereço ditado em voz alta sai errado com facilidade.
- **WhatsApp sem automação proibida.** Não há WhatsApp Web nem biblioteca não oficial. O app lê notificações, como um relógio inteligente faz, e só responde a quem mandou mensagem. O texto fica 24 horas no servidor, e códigos de verificação são ocultados.
- **Custo.** Cerca de US$ 0,001 por pergunta com o Haiku, e a busca na web custa US$ 0,01. Medi que 78% do gasto era busca e troquei por fontes gratuitas onde dava. Há um disjuntor que desliga o faturamento do projeto no GCP ao passar de R$ 10, e um limite de perguntas por dia.
- **Segurança do endpoint.** Cada pedido precisa de assinatura válida da Amazon, horário recente e o ID desta skill. As rotas do app exigem uma chave de 256 bits que só existe no app.

## O que não deu certo (ainda)

- **TV:** a API do SmartThings passou a ser paga, então a ponte local ficou pronta, mas não está publicada.
- **Busca gratuita (Tavily):** foi comparada com a do Claude e reprovada: mais lenta e com mais erros.
- **Instalar o app pela internet:** o Play Protect bloqueia apps de fora da loja que leem notificações. A instalação é pela depuração USB ou por Wi-Fi.
- **Alexa falar sozinha quando chega mensagem:** a Alexa não permite. O aviso vem na próxima vez que a skill abre.

## Como montar

Todos os segredos ficam no Secret Manager ou em pastas pessoais (`~/.ponte-whats`, `~/.ponte-tv`). Nenhum fica no repositório.

1. `infra/criar-projeto.ps1 -Faturamento <conta>` cria o projeto GCP e o disjuntor de gastos.
2. `infra/definir-chave.ps1` guarda a chave da Anthropic. Ela é digitada por você e vai direto para o Secret Manager.
3. `infra/criar-memoria.ps1` cria o Firestore.
4. `node infra/autorizar-google.mjs <client_secret.json>` autoriza Gmail e Agenda. Use um cliente OAuth "App para computador".
5. `infra/publicar.ps1 -SkillId <id da skill>` publica o servidor. No console da Alexa, cole o modelo de `skill/modelo-pt-BR.json` e use o endereço HTTPS que o script mostra.
6. WhatsApp: rode `node infra/criar-whats.mjs`, depois `ponte-whats/gerar.ps1`, e instale com `adb install`.

Testes: `npm test` em `servidor/` e em `ponte-tv/`.

## Licença

MIT
