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
export const MAX_TENTATIVAS_REGIAO = 24;
export const CHANCE_VILA_PERTO_SPAWN = 0.5; // chance média: metade dos mundos
export const DISTANCIA_VILA_SPAWN_MIN = 384;
export const DISTANCIA_VILA_SPAWN_MAX = 704; // pontos alternativos se o terreno não servir (ex.: candidato no mar)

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
// `sal` é o sal do mundo (1.4.4): sorteado na primeira carga e
// guardado em dynamic property, para mundos diferentes terem
// vilas em lugares/nomes/modelos diferentes — antes era só a
// coordenada da região e todo mundo tinha vila no mesmo ponto.
// sal 0 = comportamento legado (mundos que já tinham registro).
export function candidataDaRegiao(regiaoX, regiaoZ, tentativa = 0, sal = 0) {
    const rng = rngDaSemente(hashRegiao(regiaoX, regiaoZ, sal));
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
        const rngTentativa = rngDaSemente(hashRegiao(regiaoX, regiaoZ, 12345 + sal));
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
        nome: NOMES_VILAS[hashRegiao(regiaoX, regiaoZ, 99 + sal) % NOMES_VILAS.length],
        semente: hashRegiao(regiaoX, regiaoZ, 7 + sal)
    };
}

// Vila perto do spawn (1.5.1): além das vilas de região, cada
// mundo tem chance média (50%, determinística pelo sal do mundo)
// de ter UMA vila a 384-704 blocos do spawn — perto o bastante
// para achar no começo do jogo pelo marcador do mapa, longe o
// bastante para não nascer em cima do jogador. Tentativas
// alternativas giram em espiral curta ao redor do ponto sorteado.
export function candidataPertoSpawn(spawnX, spawnZ, tentativa = 0, sal = 0) {
    const rng = rngDaSemente(hashRegiao(7919, 104729, sal));
    if (rng() >= CHANCE_VILA_PERTO_SPAWN) return null;
    const angulo = rng() * Math.PI * 2;
    const distancia = DISTANCIA_VILA_SPAWN_MIN +
        Math.floor(rng() * (DISTANCIA_VILA_SPAWN_MAX - DISTANCIA_VILA_SPAWN_MIN));
    let x = Math.round(spawnX + Math.cos(angulo) * distancia);
    let z = Math.round(spawnZ + Math.sin(angulo) * distancia);
    if (tentativa > 0) {
        const ang = angulo + tentativa * 2.399963;
        const dist = 96 * Math.sqrt(tentativa);
        x += Math.floor(Math.cos(ang) * dist);
        z += Math.floor(Math.sin(ang) * dist);
    }
    return {
        pertoSpawn: true,
        tentativa,
        x,
        z,
        nome: NOMES_VILAS[hashRegiao(7919, 104729, 99 + sal) % NOMES_VILAS.length],
        semente: hashRegiao(7919, 104729, 7 + sal)
    };
}

// Plano da vila (1.5.0): as casas não são mais desenhadas por
// código — são as estruturas que o Carlos construiu à mão
// (estruturas-dados.js). Igreja no centro, frente para +Z (sul),
// praça em frente a ela, e 6 casas em anel de raio ~25 alternando
// Casa Pequena e Casa Ferreiro, frente (lado da porta) virada
// para o centro/praça. Determinístico a partir da semente.
export const MODELOS_CASA = ["casaPequena", "casaFerreiro"];
export function planoDaVila(semente) {
    const rng = rngDaSemente(semente);
    const quantidade = 6;
    const fase = Math.floor(rng() * 2); // qual modelo começa o anel
    const anguloBase = rng() * Math.PI * 2;
    const casas = [];
    for (let i = 0; i < quantidade; i++) {
        const modelo = MODELOS_CASA[(i + fase) % 2];
        // Jitter pequeno: casa de 11 de largura a raio 25 ocupa
        // ~26 graus do anel de 60; jitter grande encostaria uma
        // casa na outra.
        const angulo = anguloBase + (i / quantidade) * Math.PI * 2 + (rng() - 0.5) * 0.12;
        const raio = 24 + Math.floor(rng() * 3); // 24 a 26 do centro
        // Rotação cardinal (0-3) com a frente da casa virada para
        // o centro: frente desejada = vetor casa -> centro.
        // Índices de frente, giro horário visto de cima:
        // 0 = -Z (norte), 1 = +X (leste), 2 = +Z (sul), 3 = -X.
        const frenteX = -Math.cos(angulo);
        const frenteZ = -Math.sin(angulo);
        const rotacao = Math.abs(frenteX) > Math.abs(frenteZ)
            ? (frenteX > 0 ? 1 : 3)
            : (frenteZ > 0 ? 2 : 0);
        casas.push({ modelo, angulo, raio, rotacao });
    }
    // Igreja: modelo já nasce com a frente para +Z e fica assim
    // (rotação 0), praça ao sul dela.
    return { quantidade, casas, igreja: { modelo: "igreja", rotacao: 0 } };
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


// ---------- Rotação de estrutura do Carlos (1.5.0, puro) ----------
// Gira um ponto local (x, z) dentro da caixa sx x sz da estrutura.
// rotacao é o giro horário visto de cima, consistente com
// rotacionar(): 0 frente -Z, 1 frente +X, 2 frente +Z, 3 frente -X
// (para modelo cuja frente é -Z; a Igreja, frente +Z, usa rotacao 0
// para continuar virada para o sul). Devolve também as dimensões da
// pegada já girada. Girar 4x volta exatamente ao ponto original.
export function girarPontoEstrutura(x, z, sx, sz, rotacao) {
    switch (((rotacao % 4) + 4) % 4) {
        case 1: return { x: sz - 1 - z, z: x, largura: sz, profundidade: sx };
        case 2: return { x: sx - 1 - x, z: sz - 1 - z, largura: sx, profundidade: sz };
        case 3: return { x: z, z: sx - 1 - x, largura: sz, profundidade: sx };
        default: return { x, z, largura: sx, profundidade: sz };
    }
}

// Gira um vetor/direção local (para entidade e ponto de nascimento,
// coordenadas contínuas, sem o -1 da grade de blocos).
export function girarVetorEstrutura(x, z, sx, sz, rotacao) {
    switch (((rotacao % 4) + 4) % 4) {
        case 1: return { x: sz - z, z: x, largura: sz, profundidade: sx };
        case 2: return { x: sx - x, z: sz - z, largura: sx, profundidade: sz };
        case 3: return { x: z, z: sx - x, largura: sz, profundidade: sx };
        default: return { x, z, largura: sx, profundidade: sz };
    }
}

// Sequências de giro horário (visto de cima) de cada convenção de
// direção presente nos modelos. Conferido nas posições reais:
// - weirdo_direction (escada): 0=leste 1=oeste 2=sul 3=norte; a
//   escada da frente do telhado da Casa Pequena (z mínimo) tem 2
//   (sobe para +Z, rumo à cumeeira). Giro: norte->leste->sul->oeste.
// - direction de cama: cabeceira em relação ao pé — Casa Pequena
//   direction=1 com cabeceira a oeste do pé; Casa Ferreiro
//   direction=0 com cabeceira ao sul do pé. Logo 0=sul, 1=oeste,
//   2=norte, 3=leste e o giro horário soma 1 (sul->oeste->norte).
// - direction de alçapão: lado da parede onde ele está pendurado —
//   parede -X tem 1, +X tem 0, +Z tem 2, -Z tem 3 (amostras nas
//   três estruturas). Giro horário: leste(0)->sul(2)->oeste(1)->
//   norte(3), ou seja, convenção diferente da cama!
// - facing_direction (escada de mão): 2=norte 3=sul 4=oeste
//   5=leste (0/1 são baixo/cima e não giram). A escada da Igreja em
//   x=4 tem 4 (oeste, encostada na parede leste).
// - minecraft:cardinal_direction: string, gira norte->leste->sul->
//   oeste (portas e bancadas).
// - pillar_axis: x<->z em giro ímpar, y fica.
// - conexões (cerca/painel/parede): o valor do lado norte vai para
//   o leste no giro 1, e assim por diante.
// - minecraft:corner (escada de canto): left/right é relativo ao
//   sentido da escada; rotação (sem espelho) preserva — não mexe.
// O resto (open_bit, upside_down_bit, vertical_half, hanging,
// attachment...) não depende de direção e passa direto. Se algum
// estado não existir na versão, o fallback de bloco puro em
// vilas.js já cobre.
const GIRO_CARDEAL = { north: "east", east: "south", south: "west", west: "north" };
const GIRO_WEIRDO = [3, 0, 2, 1];       // norte, leste, sul, oeste
const GIRO_ALCAPAO = [0, 2, 1, 3];      // leste, sul, oeste, norte
const GIRO_FACING = [2, 5, 3, 4];       // norte, leste, sul, oeste
const LADOS = ["north", "east", "south", "west"];

export function girarEstadosBloco(id, estados, rotacao) {
    if (!estados) return undefined;
    const rot = ((rotacao % 4) + 4) % 4;
    if (rot === 0) return estados;
    const saida = { ...estados };
    for (const [nome, valor] of Object.entries(estados)) {
        if (nome === "minecraft:cardinal_direction" && GIRO_CARDEAL[valor]) {
            let v = valor;
            for (let i = 0; i < rot; i++) v = GIRO_CARDEAL[v];
            saida[nome] = v;
        } else if (nome === "weirdo_direction") {
            saida[nome] = GIRO_WEIRDO[(GIRO_WEIRDO.indexOf(valor) + rot) % 4];
        } else if (nome === "direction") {
            saida[nome] = id.endsWith("_trapdoor")
                ? GIRO_ALCAPAO[(GIRO_ALCAPAO.indexOf(valor) + rot) % 4]
                : (valor + rot) % 4; // cama
        } else if (nome === "facing_direction" && GIRO_FACING.includes(valor)) {
            saida[nome] = GIRO_FACING[(GIRO_FACING.indexOf(valor) + rot) % 4];
        } else if (nome === "pillar_axis" && valor !== "y") {
            saida[nome] = rot % 2 === 1 ? (valor === "x" ? "z" : "x") : valor;
        }
    }
    // Conexões laterais: cada lado recebe o valor do lado que,
    // girando horário, cai nele (norte -> leste -> sul -> oeste).
    for (const prefixo of ["minecraft:connection_", "wall_connection_type_"]) {
        const valores = LADOS.map((lado) => estados[prefixo + lado]);
        if (valores.every((v) => v === undefined)) continue;
        LADOS.forEach((lado, i) => {
            const origem = valores[(((i - rot) % 4) + 4) % 4];
            if (origem === undefined) delete saida[prefixo + lado];
            else saida[prefixo + lado] = origem;
        });
    }
    return saida;
}

// ---------- Plano do telhado (puro, testável com Node) ----------
// Legado das casas desenhadas por código (até a 1.4.6): mantido
// porque é lógica pura testada e pode servir de novo; a 1.5.0
// constrói as estruturas do Carlos e não chama mais isto.
// Retorna TODAS as células do telhado de uma casa: { lx, ly, lz,
// tipo: "escada"|"laje"|"tabua", lado }. A 1.4.2 só colocava as
// escadas da borda (beiral + fileira da parede) e a cumeeira de
// laje: as fileiras internas (lz -1 e +1 numa casa de 5) nunca
// eram colocadas e o telhado nascia com buracos visíveis de cima.
// Agora cada fileira de lz entre o beiral e a cumeeira tem célula:
// beiral e parede em escada subindo, miolo em laje no nível da
// cumeeira, e as empenas (triângulos laterais) fechadas com tábua
// até encostar no telhado.
export function planoTelhado(modelo, w, d, h) {
    const hx = Math.floor(w / 2);
    const hzMin = -Math.floor(d / 2);
    const hzMax = hzMin + d - 1;
    const celulas = [];
    if (modelo === "torre") {
        // Pirâmide sobre a varanda: laje cheia, anel de escadas
        // viradas para fora e miolo de laje — sem célula faltando.
        for (let lx = -hx; lx <= hx; lx++)
            for (let lz = hzMin; lz <= hzMax; lz++)
                celulas.push({ lx, ly: h + 4, lz, tipo: "laje" });
        for (let lx = -hx + 1; lx <= hx - 1; lx++) {
            for (let lz = hzMin + 1; lz <= hzMax - 1; lz++) {
                const borda = lx === -hx + 1 || lx === hx - 1 || lz === hzMin + 1 || lz === hzMax - 1;
                if (!borda) {
                    celulas.push({ lx, ly: h + 5, lz, tipo: "laje" });
                    continue;
                }
                const lado = lz === hzMin + 1 ? "frente"
                    : lz === hzMax - 1 ? "fundo"
                    : lx === -hx + 1 ? "esquerda" : "direita";
                celulas.push({ lx, ly: h + 5, lz, tipo: "escada", lado });
            }
        }
        return celulas;
    }
    // 1.4.6: telhado inclinado de verdade (a 1.4.5 parecia laje
    // gigante: miolo inteiro de laje no mesmo nível e beiral
    // lateral de 1 bloco em volta). Agora cada fileira sobe um
    // degrau do beiral até a cumeeira — escadas em todas as
    // fileiras, só a(s) fileira(s) da cumeeira em laje — e sem
    // beiral lateral (lx só até a parede), então o telhado lê
    // como telhado de vila normal, com cumeeira visível.
    const alturaFileira = (lz) => {
        const distBorda = Math.min(lz - (hzMin - 1), (hzMax + 1) - lz);
        return h + 1 + distBorda;
    };
    const alturaMax = Math.max(...Array.from(
        { length: d + 2 }, (_, i) => alturaFileira(hzMin - 1 + i)));
    for (let lz = hzMin - 1; lz <= hzMax + 1; lz++) {
        const ly = alturaFileira(lz);
        const tipo = ly === alturaMax ? "laje" : "escada";
        const lado = lz <= (hzMin + hzMax) / 2 ? "frente" : "fundo";
        for (let lx = -hx; lx <= hx; lx++) {
            celulas.push({ lx, ly, lz, tipo, lado });
        }
    }
    // Empenas: fecha o triângulo lateral com tábua até o telhado.
    for (const lx of [-hx, hx]) {
        for (let lz = hzMin; lz <= hzMax; lz++) {
            for (let ly = h + 1; ly < alturaFileira(lz); ly++) {
                celulas.push({ lx, ly, lz, tipo: "tabua" });
            }
        }
    }
    return celulas;
}

// ---------- Janelas e escada da porta (1.4.6, puros) ----------
// Feedback do Carlos: vidro colado na porta não fecha (painel de
// vidro ao lado da porta fica aberto/feio) — tem que ter bloco
// sólido entre janela e porta. planoJanelas devolve os painéis
// { lx, ly, lz, parede } garantindo: nenhum painel adjacente à
// porta (lx 0, hzMin), todo painel flanqueado por bloco sólido
// dos dois lados na mesma parede. Casa pequena (5 de largura)
// não tem janela na frente: sobraria painel no canto colado na
// parede lateral. Frente só nas casas de 7 (painéis em lx +-2,
// com lx +-1 sólido entre porta e janela e canto em lx +-3).
export function planoJanelas(modelo, w, d, h) {
    const hx = Math.floor(w / 2);
    const hzMin = -Math.floor(d / 2);
    const hzMax = hzMin + d - 1;
    const yJanela = modelo === "torre" ? [3, 6] : [2];
    const janelas = [];
    for (const ly of yJanela) {
        if (hx >= 3) {
            janelas.push({ lx: -2, ly, lz: hzMin, parede: "frente" });
            janelas.push({ lx: 2, ly, lz: hzMin, parede: "frente" });
        }
        janelas.push({ lx: -hx, ly, lz: 0, parede: "esquerda" });
        janelas.push({ lx: hx, ly, lz: 0, parede: "direita" });
        if (modelo !== "pequena") {
            janelas.push({ lx: 0, ly, lz: hzMax, parede: "fundo" });
        }
    }
    return janelas;
}

// Escada/patamar na frente da porta: a casa senta com o piso 1
// bloco acima do terreno da plataforma, então sem degrau o
// aldeão (e o jogador) tem que pular para entrar.
export function planoEscadaPorta(modelo, d) {
    const hzMin = -Math.floor(d / 2);
    // Escada no nível do piso encostada na porta/deck, subindo
    // em direção à casa: caminho (topo do terreno) -> meio
    // degrau -> piso, sem pulo. O caminho termina na base dela.
    const lz = modelo === "varanda" ? hzMin - 3 : hzMin - 1;
    return [{ lx: 0, ly: 0, lz, tipo: "escada", lado: "frente" }];
}

// ---------- Moradores (1.4.6, puro) ----------
// Vila normal: aldeões vanilla morando nas casas; o Perigo é
// raro — 15% por morador, sorteio determinístico da semente da
// vila (revisitar/reconstruir não re-rola quem é Perigo).
export const CHANCE_PERIGO_MORADOR = 0.15;
export function sorteioMoradores(semente, quantidade) {
    const rng = rngDaSemente(semente ^ 0x51ab3);
    return Array.from({ length: quantidade },
        () => (rng() < CHANCE_PERIGO_MORADOR ? "perigo" : "aldeao"));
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
function ehAgua(a) {
    return a === "agua" || (a !== null && typeof a === "object" && a.agua === true);
}

// Fração de água num lote (casa/praça); null se quase nada carregado.
function fracaoAgua(amostras) {
    const carregadas = (amostras || []).filter((a) => a !== null);
    if (carregadas.length < 3) return null;
    return carregadas.filter(ehAgua).length / carregadas.length;
}

export function avaliarAmostras(amostras, opcoes = {}) {
    const total = amostras.length;
    const carregadas = amostras.filter((a) => a !== null);
    if (total === 0 || carregadas.length < total * 0.6) {
        return { ok: false, motivo: "esperar", detalhe: "chunk descarregado" };
    }
    const aguas = carregadas.filter(ehAgua).length;
    const pctAgua = Math.round((aguas / carregadas.length) * 100);
    // 1.4.4: com terraplanagem a vila gera o próprio terreno
    // (plataforma/ilha), então água, bioma e lote molhado não
    // rejeitam mais — mar vira ilha, lago vira aterro. Só rejeita
    // construção de verdade no caminho (não atropelar o jogador)
    // e paredão extremo. baseY nasce acima da superfície da água
    // (amostra de água traz o Y do primeiro bloco livre acima
    // dela; +2 põe o chão da praça 1 bloco acima da água).
    if (opcoes.terraformar) {
        if ((opcoes.sinaisConstrucao || 0) >= 3) {
            return { ok: false, motivo: "rejeitar", detalhe: `construcao perto (${opcoes.sinaisConstrucao} sinais)` };
        }
        const alturasTerra = carregadas.filter((a) => !ehAgua(a)).map((a) => a.y).sort((a, b) => a - b);
        // Nível da água também das amostras dos lotes/praça: a
        // grade do raio pode cair em terra baixa enquanto os lotes
        // estão no lago — sem isso o baseY nascia submerso.
        const todas = carregadas.concat(
            (opcoes.amostrasCasas || []).flat(),
            opcoes.amostrasPraca || []
        ).filter((a) => a !== null);
        const niveis = todas.filter(ehAgua)
            .map((a) => (typeof a === "object" ? a.y : null))
            .filter((y) => Number.isFinite(y));
        let baseY = alturasTerra.length > 0
            ? alturasTerra[Math.floor(alturasTerra.length / 2)]
            : 64;
        if (niveis.length > 0) baseY = Math.max(baseY, Math.max(...niveis) + 2);
        let desnivel = 0;
        if (alturasTerra.length > 4) {
            const p10 = alturasTerra[Math.floor(alturasTerra.length * 0.1)];
            const p90 = alturasTerra[Math.min(alturasTerra.length - 1, Math.floor(alturasTerra.length * 0.9))];
            desnivel = p90 - p10;
            if (desnivel > 24) {
                return { ok: false, motivo: "rejeitar", detalhe: `desnivel ${desnivel}` };
            }
        }
        return {
            ok: true, baseY, ilha: pctAgua > 25 || niveis.length > 0,
            nivelAgua: niveis.length > 0 ? Math.max(...niveis) - 1 : null,
            pctAgua,
            detalhe: `terraformar agua ${pctAgua}% desnivel ${desnivel}`
        };
    }
    if (pctAgua > 50) {
        return { ok: false, motivo: "rejeitar", detalhe: `agua ${pctAgua}%` };
    }
    const bioma = opcoes.biomaCentro || "";
    if (biomaBloqueado(bioma) && pctAgua > 35) {
        return { ok: false, motivo: "rejeitar", detalhe: `bioma ${String(bioma).replace(/^minecraft:/, "")} agua ${pctAgua}%` };
    }
    // 1.4.3: maioria no raio inteiro não basta — na 1.4.2 a vila
    // nasceu dentro de um lago porque a margem contava como terra
    // e os lotes das casas/praça estavam na água. Cada lote é
    // avaliado: casa com maioria de água no lote é casa molhada;
    // se mais de 25% das casas (ou a praça) estiverem molhadas, o
    // ponto é rejeitado e a busca desloca para terra firme.
    if (Array.isArray(opcoes.amostrasCasas) && opcoes.amostrasCasas.length > 0) {
        let molhadas = 0;
        let avaliadas = 0;
        for (const lote of opcoes.amostrasCasas) {
            const f = fracaoAgua(lote);
            if (f === null) continue;
            avaliadas++;
            if (f > 0.5) molhadas++;
        }
        if (avaliadas > 0 && molhadas / avaliadas > 0.25) {
            return {
                ok: false, motivo: "rejeitar",
                detalhe: `casas na agua ${molhadas}/${avaliadas}`
            };
        }
    }
    const fPraca = fracaoAgua(opcoes.amostrasPraca);
    if (fPraca !== null && fPraca > 0.5) {
        return {
            ok: false, motivo: "rejeitar",
            detalhe: `praca na agua ${Math.round(fPraca * 100)}%`
        };
    }
    const alturas = carregadas.filter((a) => !ehAgua(a)).map((a) => a.y).sort((a, b) => a - b);
    if (alturas.length === 0) {
        return { ok: false, motivo: "rejeitar", detalhe: `agua ${pctAgua}%` };
    }
    let baseY = alturas[Math.floor(alturas.length / 2)];
    // O piso da vila (baseY) e o chão da praça/caminhos (baseY-1)
    // têm que ficar ACIMA da superfície da água amostrada: na
    // 1.4.2 a mediana da margem deixava o piso no nível/abaixo da
    // água e a vila nascia inundada. Amostra de água traz o Y do
    // primeiro bloco livre acima dela; baseY >= esse Y + 1 põe o
    // cascalho da praça fora d'água e a fundação vira plataforma.
    // Se precisar subir mais de 3 acima da mediana, é lago/fundo
    // de vale: rejeita e desloca o ponto em vez de erguer palafita.
    const niveisAgua = carregadas.filter(ehAgua)
        .map((a) => (typeof a === "object" ? a.y : null))
        .filter((y) => Number.isFinite(y));
    if (niveisAgua.length > 0) {
        const baseMinima = Math.max(...niveisAgua) + 1;
        if (baseMinima > baseY + 3) {
            return {
                ok: false, motivo: "rejeitar",
                detalhe: `agua acima do piso (nivel ${baseMinima - 1})`
            };
        }
        baseY = Math.max(baseY, baseMinima);
    }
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

// ---------- Plataforma de terreno (1.4.4, pura) ----------
// A vila não procura mais terra perfeita: ela GERA o terreno.
// planoPlataforma devolve as colunas de um disco de raio 42:
// núcleo plano (raio <= 36, topo em baseY-1, onde ficam praça,
// caminhos e casas — casa mais longe fica a raio 28 + meia casa)
// e borda em rampa suave (36..42, topo descendo 1 a cada 2 de
// raio) para parecer colina/ilha natural, não cilindro. A borda
// tem jitter determinístico de +-1 no raio para não ser um
// círculo perfeito. topo é relativo ao baseY (piso das casas).
export const RAIO_PLATAFORMA_VILA = 42;
export const RAIO_NUCLEO_PLATAFORMA = 36;

export function planoPlataforma() {
    const colunas = [];
    for (let dx = -RAIO_PLATAFORMA_VILA; dx <= RAIO_PLATAFORMA_VILA; dx++) {
        for (let dz = -RAIO_PLATAFORMA_VILA; dz <= RAIO_PLATAFORMA_VILA; dz++) {
            const dist = Math.hypot(dx, dz);
            const jitter = (hashRegiao(dx, dz, 4242) % 3) - 1; // -1, 0 ou 1
            if (dist > RAIO_PLATAFORMA_VILA + jitter) continue;
            const topo = dist <= RAIO_NUCLEO_PLATAFORMA
                ? -1
                : -1 - Math.floor((dist - RAIO_NUCLEO_PLATAFORMA) / 2);
            colunas.push({ dx, dz, dist, topo });
        }
    }
    return colunas;
}

// Profundidade de preenchimento abaixo do topo da coluna. Em
// terra, 5 bastam (o resto já é chão e a aplicação condicional
// pula bloco sólido). Na água (ilha), o centro desce até 22 e a
// borda até 8: o fundo vira um cone que mergulha na água em vez
// de uma laje flutuando com parede vertical.
export function profundidadePlataforma(dist, ilha) {
    if (!ilha) return 5;
    return Math.max(8, 22 - Math.floor(dist / 3));
}
