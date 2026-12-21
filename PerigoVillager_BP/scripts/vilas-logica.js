// Lógica pura das Vilas do Perigo (sem @minecraft/server): dá para
// testar com Node fora do jogo. A construção fica em vilas.js.

// Uma vila candidata por região de 1792x1792 blocos. O centro fica
// perto do meio da região (jitter de ±128), então duas vilas de
// regiões vizinhas nascem a pelo menos 1792 - 256 = 1536 blocos uma
// da outra — a distância mínima pedida (~1500) sai da geometria, e o
// registro ainda confere antes de construir.
export const TAMANHO_REGIAO_VILA = 1792;
export const CHANCE_REGIAO_COM_VILA = 0.65;
export const DISTANCIA_MINIMA_VILAS = 1500;
export const DISTANCIA_MINIMA_SPAWN = 256;
export const RAIO_GERACAO_VILA = 110; // jogador a até 110 blocos dispara a tentativa
export const MAX_TENTATIVAS_REGIAO = 24; // pontos alternativos se o terreno não servir (ex.: candidato no mar)

const NOMES_VILAS = [
    "Vila do Perigo",
    "Perigópolis",
    "Cerejeira do Perigo",
    "Vila Caiu do Caminhão",
    "Porto Cerejeira",
    "Vila do Relógio",
    "Vila das Pétalas",
    "Beco do Perigo"
];

// Hash determinístico (FNV-1a + mistura) das coordenadas da região:
// revisitar a região sempre sorteia o mesmo ponto, nunca re-rola.
export function hashRegiao(regiaoX, regiaoZ, sal = 0) {
    let h = 2166136261 >>> 0;
    const texto = `${regiaoX},${regiaoZ},${sal}`;
    for (let i = 0; i < texto.length; i++) {
        h ^= texto.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    h ^= h >>> 15;
    h = Math.imul(h, 2246822519);
    h ^= h >>> 13;
    return h >>> 0;
}

// RNG determinístico a partir de uma semente (mulberry32).
export function rngDaSemente(semente) {
    let a = semente >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function regiaoDe(x, z) {
    return {
        regiaoX: Math.floor(x / TAMANHO_REGIAO_VILA),
        regiaoZ: Math.floor(z / TAMANHO_REGIAO_VILA)
    };
}

// Ponto candidato da região, ou null se a região não tem vila
// (chance determinística). `tentativa` desloca o ponto em anéis ao
// redor do candidato original quando o terreno não serve.
export function candidataDaRegiao(regiaoX, regiaoZ, tentativa = 0) {
    const rng = rngDaSemente(hashRegiao(regiaoX, regiaoZ));
    if (rng() >= CHANCE_REGIAO_COM_VILA) return null;
    const centroX = regiaoX * TAMANHO_REGIAO_VILA + TAMANHO_REGIAO_VILA / 2;
    const centroZ = regiaoZ * TAMANHO_REGIAO_VILA + TAMANHO_REGIAO_VILA / 2;
    const jitterX = Math.floor((rng() * 2 - 1) * 128);
    const jitterZ = Math.floor((rng() * 2 - 1) * 128);
    let x = centroX + jitterX;
    let z = centroZ + jitterZ;
    if (tentativa > 0) {
        // Espiral de ângulo áureo: os pontos alternativos cobrem a
        // região em todas as direções, cada vez mais longe do ponto
        // original (112, 158, 194, ... até ~549 blocos na 24ª), para
        // achar terra firme mesmo se o candidato nasceu no mar.
        const rngTentativa = rngDaSemente(hashRegiao(regiaoX, regiaoZ, 12345));
        const ang = rngTentativa() * Math.PI * 2 + tentativa * 2.399963; // ângulo áureo
        const dist = 112 * Math.sqrt(tentativa);
        x += Math.floor(Math.cos(ang) * dist);
        z += Math.floor(Math.sin(ang) * dist);
    }
    return {
        regiaoX,
        regiaoZ,
        tentativa,
        x,
        z,
        nome: NOMES_VILAS[hashRegiao(regiaoX, regiaoZ, 99) % NOMES_VILAS.length],
        semente: hashRegiao(regiaoX, regiaoZ, 7)
    };
}

// Plano da vila: quantas casas, de que modelo, em que ângulo/raio e
// com que rotação. Determinístico a partir da semente da região.
export function planoDaVila(semente) {
    const rng = rngDaSemente(semente);
    const quantidade = 5 + Math.floor(rng() * 5); // 5 a 9 casas
    const modelos = ["loja"]; // toda vila tem a lojinha do Perigo
    if (quantidade >= 6) modelos.push("torre");
    while (modelos.length < quantidade) {
        const sorteio = rng();
        modelos.push(sorteio < 0.45 ? "pequena" : sorteio < 0.8 ? "varanda" : "pequena");
    }
    // Embaralha mantendo a loja e a torre em posições sorteadas.
    for (let i = modelos.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [modelos[i], modelos[j]] = [modelos[j], modelos[i]];
    }
    const anguloBase = rng() * Math.PI * 2;
    const casas = modelos.map((modelo, i) => {
        const angulo = anguloBase + (i / quantidade) * Math.PI * 2 + (rng() - 0.5) * 0.25;
        const raio = 21 + Math.floor(rng() * 8); // 21 a 28 da praça
        // Rotação cardinal (0-3) com a frente da casa virada para a praça.
        const frenteX = -Math.cos(angulo);
        const frenteZ = -Math.sin(angulo);
        const rotacao = Math.abs(frenteX) > Math.abs(frenteZ)
            ? (frenteX > 0 ? 1 : 3)
            : (frenteZ > 0 ? 2 : 0);
        return { modelo, angulo, raio, rotacao };
    });
    return { quantidade, casas };
}

// Rotaciona coordenadas locais da casa (frente = -Z local) para o mundo.
// rotacao 0: frente -Z | 1: frente +X | 2: frente +Z | 3: frente -X
export function rotacionar(lx, lz, rotacao) {
    switch (((rotacao % 4) + 4) % 4) {
        case 1: return { x: -lz, z: lx };
        case 2: return { x: -lx, z: -lz };
        case 3: return { x: lz, z: -lx };
        default: return { x: lx, z: lz };
    }
}

// ---------- Avaliação de terreno (pura, testável com Node) ----------
// A 1.4.1 rejeitava TUDO: exigia terra firme e seca em ~70 pontos,
// desnível <= 4 num raio de 32 e bioma de uma lista curta nos 4
// cantos. Terreno normal (colina, praia na borda, rio cortando,
// bioma vizinho no canto) nunca passava. Agora a decisão é por
// maioria: só rejeita se a maior parte for água, se o desnível for
// extremo, ou se houver construção de verdade no caminho. O resto a
// construção resolve com fundação profunda (casas/caminhos).
const BIOMAS_BLOQUEADOS = [
    "ocean", "deep_ocean", "frozen_ocean", "deep_frozen_ocean",
    "cold_ocean", "deep_cold_ocean", "lukewarm_ocean",
    "deep_lukewarm_ocean", "warm_ocean", "river", "frozen_river",
    "nether_wastes", "basalt_deltas", "crimson_forest",
    "warped_forest", "soul_sand_valley", "the_end", "end_highlands",
    "end_midlands", "end_barrens", "small_end_islands"
];

export function biomaBloqueado(id) {
    const limpo = String(id || "").replace(/^minecraft:/, "");
    return BIOMAS_BLOQUEADOS.includes(limpo) ||
        limpo.includes("ocean") || limpo.endsWith("_river");
}

// amostras: lista de null (chunk descarregado), "agua" ou { y, id }.
// opcoes: { biomaCentro, sinaisConstrucao }.
// Retorna { ok, baseY, detalhe } ou { ok:false, motivo, detalhe },
// onde motivo é "esperar" (falta chunk) ou "rejeitar", e detalhe é
// texto curto para o chat ("agua 80%", "desnivel 18", "bioma river").
export function avaliarAmostras(amostras, opcoes = {}) {
    const total = amostras.length;
    const carregadas = amostras.filter((a) => a !== null);
    if (total === 0 || carregadas.length < total * 0.6) {
        return { ok: false, motivo: "esperar", detalhe: "chunk descarregado" };
    }
    const aguas = carregadas.filter((a) => a === "agua").length;
    const pctAgua = Math.round((aguas / carregadas.length) * 100);
    if (pctAgua > 50) {
        return { ok: false, motivo: "rejeitar", detalhe: `agua ${pctAgua}%` };
    }
    const bioma = opcoes.biomaCentro || "";
    if (biomaBloqueado(bioma) && pctAgua > 35) {
        return { ok: false, motivo: "rejeitar", detalhe: `bioma ${String(bioma).replace(/^minecraft:/, "")} agua ${pctAgua}%` };
    }
    const alturas = carregadas.filter((a) => a !== "agua").map((a) => a.y).sort((a, b) => a - b);
    if (alturas.length === 0) {
        return { ok: false, motivo: "rejeitar", detalhe: `agua ${pctAgua}%` };
    }
    const baseY = alturas[Math.floor(alturas.length / 2)];
    // Desnível "útil" entre os percentis 10 e 90: ignora um pico ou
    // um buraco isolado na borda; colina normal passa, paredão não.
    const p10 = alturas[Math.floor(alturas.length * 0.1)];
    const p90 = alturas[Math.min(alturas.length - 1, Math.floor(alturas.length * 0.9))];
    const desnivel = p90 - p10;
    if (desnivel > 16) {
        return { ok: false, motivo: "rejeitar", detalhe: `desnivel ${desnivel}` };
    }
    if ((opcoes.sinaisConstrucao || 0) >= 3) {
        return { ok: false, motivo: "rejeitar", detalhe: `construcao perto (${opcoes.sinaisConstrucao} sinais)` };
    }
    return { ok: true, baseY, detalhe: `agua ${pctAgua}% desnivel ${desnivel}` };
}
