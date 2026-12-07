// Palavras com que um pedido costuma começar. O campo de fala livre da Alexa (AMAZON.SearchQuery)
// exige uma palavra de apoio e a joga fora, então cada uma tem a sua intenção e o servidor
// recoloca a palavra na frente. Usado aqui e em skill/gerar-modelo.mjs.
export const PALAVRAS = {
  Qual: "qual", Quais: "quais", Quem: "quem", Quando: "quando", Quanto: "quanto", Quantos: "quantos",
  Onde: "onde", Como: "como", Porque: "por que", Oque: "o que", Que: "que",
  Vai: "vai", Tem: "tem", Posso: "posso", Pesquise: "pesquise", Procure: "procure",
  Explique: "explique", Conte: "conte", Lembre: "lembre", Teste: "teste",
};

export const fraseDaIntencao = (nome, fala) => {
  const chave = nome.startsWith("Fala") ? nome.slice(4) : null;
  const palavra = chave && Object.hasOwn(PALAVRAS, chave) ? PALAVRAS[chave] : "";
  return [palavra, fala].filter(Boolean).join(" ").trim();
};
