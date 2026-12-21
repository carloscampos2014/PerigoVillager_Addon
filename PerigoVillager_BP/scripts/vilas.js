// ==========================================
// VILAS DO PERIGO: vilas de madeira de cerejeira pelo mundo
// ==========================================
// Várias vilas espalhadas pelo Overworld, no mesmo espírito dos
// domos iniciais: nada de worldgen de verdade (o script do Bedrock
// não coloca estrutura na geração do chunk), e sim construção por
// script quando um jogador chega perto do ponto sorteado.
//
// Como funciona:
// - O mundo é dividido em regiões de 1792x1792 blocos. Cada região
//   tem 65% de chance (determinística, pela coordenada da região)
//   de ter uma vila candidata perto do centro — revisitar nunca
//   re-rola o sorteio. Regiões vizinhas garantem >= 1536 blocos
//   entre vilas pela geometria (ver vilas-logica.js).
// - Quando um jogador chega a até 110 blocos do ponto candidato, a
//   vila GERA o próprio terreno (1.4.4): plataforma de terra de
//   raio 42 com borda em rampa (ilha, se o ponto cair na água),
//   grama por cima e limpeza de água/árvore acima dela. Água,
//   bioma e lote molhado não rejeitam mais; só construção de
//   verdade no caminho (não atropelar o jogador) e paredão
//   extremo deslocam o ponto, com o motivo no chat.
// - O ponto de cada região mistura um sal sorteado por mundo
//   (1.4.4, dynamic property): mundos diferentes têm vilas em
//   lugares diferentes. Mundo que já tinha registro antes da
//   1.4.4 fica com sal 0 (lugares legados), para o marcador e as
//   vilas já planejadas não mudarem de lugar no meio do caminho.
// - Vila construída antes da 1.4.4 que estiver inundada é
//   reconstruída com plataforma quando um jogador chega perto
//   (só ela; vila antiga em terra firme não é tocada).
//   Se não servir (ex.: candidato no meio do mar), tenta pontos
//   alternativos determinísticos em espiral pela região (até 24);
//   o marcador do mapa/HUD sempre aponta para o ponto atual da
//   fila, e o jogador é avisado no chat quando o ponto muda. Só
//   depois de esgotar todos os pontos a região é rejeitada.
// - O registro (vilas construídas + regiões rejeitadas) fica numa
//   dynamic property do mundo: recarregar o mundo não duplica nem
//   reconstrói vila nenhuma.
// - A vila é construída bloco a bloco via código (sem template
//   .mcstructure): praça central, caminhos de cascalho, postes com
//   lamparina, cerejeiras decorativas e 5 a 9 casas de 4 modelos
//   (pequena, com varanda, lojinha do Perigo e torre de observação),
//   todas de madeira de cerejeira, viradas para a praça. Vila
//   normal (1.4.6): aldeões vanilla moram nas casas (cama, bancada
//   de trabalho, sino na praça, plantação), e o Perigo é raro —
//   15% por morador.
// - Os blocos são colocados numa fila (400 por tick) para não travar
//   o jogo de uma vez; os Perigos nascem no fim da construção.
// - O Mapa dos Domos mostra as vilas construídas e a vila planejada
//   mais próxima (ainda não gerada), igual aos domos pendentes.

import { world, system, BlockPermutation } from "@minecraft/server";
import {
    avaliarAmostras,
    candidataDaRegiao,
    planoDaVila,
    planoEscadaPorta,
    planoJanelas,
    planoPlataforma,
    planoTelhado,
    sorteioMoradores,
    profundidadePlataforma,
    regiaoDe,
    rngDaSemente,
    rotacionar,
    DISTANCIA_MINIMA_SPAWN,
    DISTANCIA_MINIMA_VILAS,
    MAX_TENTATIVAS_REGIAO,
    RAIO_GERACAO_VILA
} from "./vilas-logica.js";

const PROP_VILAS = "vilas_perigo_registro";
const PROP_SAL = "vilas_perigo_sal_mundo";
// Sinais de construção (jogador ou vila vanilla). IDs exatos ou
// sufixos seguros: "bed" como substring casava com bedrock e
// rejeitava terreno normal (bug da 1.4.1).
const BLOCOS_CONSTRUCAO_EXATOS = new Set([
    "minecraft:chest", "minecraft:trapped_chest", "minecraft:barrel",
    "minecraft:furnace", "minecraft:blast_furnace", "minecraft:smoker",
    "minecraft:crafting_table", "minecraft:beacon",
    "minecraft:enchanting_table", "minecraft:anvil",
    "minecraft:chipped_anvil", "minecraft:damaged_anvil",
    "minecraft:brewing_stand", "minecraft:bed"
]);
function ehSinalConstrucao(id) {
    return BLOCOS_CONSTRUCAO_EXATOS.has(id) ||
        id.endsWith("_bed") || id.endsWith("_door") ||
        id.includes("shulker_box");
}

let reportarErro = () => {};

// Registro em memória, carregado uma vez e salvo a cada mudança.
let registro = null; // { versao, vilas: [{nome,x,y,z,regiaoX,regiaoZ,terraformada,semente}], rejeitadas: ["rx,rz"], tentativas: {"rx,rz": n} }
let salMundo = 0; // sal por mundo (1.4.4); 0 = legado
const regioesEmConstrucao = new Set();
const vilasReconstruindo = new Set();
const ultimaChecagemInundada = new Map(); // chave -> Date.now() da última checagem seca

// Sal do mundo: sorteado e guardado na primeira carga de um mundo
// novo. Se o mundo já tinha registro de vila (pré-1.4.4), fica 0
// para sempre: os pontos planejados/marcados não mudam de lugar.
function carregarSal(tinhaRegistro) {
    try {
        const salvo = world.getDynamicProperty(PROP_SAL);
        if (typeof salvo === "number") { salMundo = salvo; return; }
        salMundo = tinhaRegistro ? 0 : 1 + Math.floor(Math.random() * 2000000000);
        world.setDynamicProperty(PROP_SAL, salMundo);
    } catch (e) { salMundo = 0; }
}

function carregarRegistro() {
    if (registro) return registro;
    registro = { versao: 4, vilas: [], rejeitadas: [], tentativas: {} };
    try {
        const raw = world.getDynamicProperty(PROP_VILAS);
        carregarSal(!!raw);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.vilas)) registro.vilas = parsed.vilas;
            if (parsed && parsed.versao >= 4) {
                if (Array.isArray(parsed.rejeitadas)) registro.rejeitadas = parsed.rejeitadas;
                if (parsed.tentativas) registro.tentativas = parsed.tentativas;
            } else if (parsed) {
                // Migração -> 1.4.4: limpa rejeitadas/tentativas
                // (a terraplanagem constrói onde antes rejeitava:
                // mar, lago, lote molhado); vilas já construídas
                // ficam, e a inundada é reconstruída ao chegar
                // perto (ver verificarVilasInundadas).
                registro.rejeitadas = [];
                registro.tentativas = {};
                salvarRegistro();
            }
        }
    } catch (e) { reportarErro("vila:carregar_registro", e); }
    return registro;
}

function salvarRegistro() {
    try {
        world.setDynamicProperty(PROP_VILAS, JSON.stringify(registro));
    } catch (e) { reportarErro("vila:salvar_registro", e); }
}

export function listarVilas() {
    return carregarRegistro().vilas;
}

function regiaoJaResolvida(regiaoX, regiaoZ) {
    const reg = carregarRegistro();
    if (reg.rejeitadas.includes(`${regiaoX},${regiaoZ}`)) return true;
    return reg.vilas.some((v) => v.regiaoX === regiaoX && v.regiaoZ === regiaoZ);
}

function longeDeTudo(x, z) {
    const spawn = world.getDefaultSpawnLocation();
    if (Math.hypot(x - spawn.x, z - spawn.z) < DISTANCIA_MINIMA_SPAWN) return false;
    return carregarRegistro().vilas.every(
        (v) => Math.hypot(x - v.x, z - v.z) >= DISTANCIA_MINIMA_VILAS
    );
}

// Vila construída mais próxima do jogador (para HUD/mapa).
export function vilaConstruidaMaisProxima(player) {
    if (player.dimension.id !== "minecraft:overworld") return null;
    let melhor = null;
    for (const vila of listarVilas()) {
        const dx = vila.x + 0.5 - player.location.x;
        const dz = vila.z + 0.5 - player.location.z;
        const dist = Math.floor(Math.hypot(dx, dz));
        if (!melhor || dist < melhor.dist) melhor = { vila, dist, dx, dz };
    }
    return melhor;
}

// Ponto atual da fila de tentativas da região: o marcador do mapa
// aponta para cá, nunca para um ponto já rejeitado pelo terreno.
function tentativaAtual(regiaoX, regiaoZ) {
    const t = carregarRegistro().tentativas[`${regiaoX},${regiaoZ}`];
    return Number.isInteger(t) && t >= 0 && t < MAX_TENTATIVAS_REGIAO ? t : 0;
}

// Vila planejada (candidata ainda não gerada) mais próxima, olhando
// as regiões ao redor do jogador. É o que o mapa mostra para o
// jogador saber para onde voar — igual aos domos pendentes.
export function vilaPlanejadaMaisProxima(player) {
    if (player.dimension.id !== "minecraft:overworld") return null;
    const { regiaoX, regiaoZ } = regiaoDe(player.location.x, player.location.z);
    let melhor = null;
    for (let rx = regiaoX - 2; rx <= regiaoX + 2; rx++) {
        for (let rz = regiaoZ - 2; rz <= regiaoZ + 2; rz++) {
            if (regiaoJaResolvida(rx, rz)) continue;
            const cand = candidataDaRegiao(rx, rz, tentativaAtual(rx, rz), salMundo);
            if (!cand || !longeDeTudo(cand.x, cand.z)) continue;
            const dx = cand.x + 0.5 - player.location.x;
            const dz = cand.z + 0.5 - player.location.z;
            const dist = Math.floor(Math.hypot(dx, dz));
            if (!melhor || dist < melhor.dist) melhor = { candidata: cand, dist, dx, dz };
        }
    }
    return melhor;
}

// ---------- Terreno ----------

// Vegetação e coisas que não são chão: a amostragem atravessa tudo
// isso e mede o solo embaixo. Na 1.4.1 flor/bambu/cacto contavam
// como chão alto e o desnível explodia em terreno normal.
const VEGETACAO_EXATA = new Set([
    "minecraft:short_grass", "minecraft:tall_grass", "minecraft:grass",
    "minecraft:fern", "minecraft:large_fern", "minecraft:dead_bush",
    "minecraft:pink_petals", "minecraft:snow_layer", "minecraft:kelp",
    "minecraft:seagrass", "minecraft:tall_seagrass",
    "minecraft:sea_pickle", "minecraft:lily_pad",
    "minecraft:sugar_cane", "minecraft:cactus", "minecraft:bamboo",
    "minecraft:bamboo_sapling", "minecraft:vine", "minecraft:glow_lichen",
    "minecraft:moss_carpet", "minecraft:pale_moss_carpet",
    "minecraft:hanging_roots", "minecraft:spore_blossom",
    "minecraft:sweet_berry_bush", "minecraft:torchflower",
    "minecraft:pitcher_plant", "minecraft:sunflower", "minecraft:lilac",
    "minecraft:rose_bush", "minecraft:peony", "minecraft:poppy",
    "minecraft:dandelion", "minecraft:blue_orchid", "minecraft:allium",
    "minecraft:azure_bluet", "minecraft:oxeye_daisy",
    "minecraft:cornflower", "minecraft:lily_of_the_valley",
    "minecraft:wither_rose", "minecraft:crimson_fungus",
    "minecraft:warped_fungus", "minecraft:nether_sprouts",
    "minecraft:twisting_vines", "minecraft:weeping_vines",
    "minecraft:big_dripleaf", "minecraft:small_dripleaf",
    "minecraft:azalea", "minecraft:flowering_azalea",
    "minecraft:mangrove_propagule", "minecraft:brown_mushroom",
    "minecraft:red_mushroom", "minecraft:structure_void"
]);
function ehVegetacao(id) {
    return VEGETACAO_EXATA.has(id) ||
        id.endsWith("_leaves") || id.endsWith("_log") ||
        id.endsWith("_wood") || id.endsWith("_stem") ||
        id.endsWith("_hyphae") || id.endsWith("_sapling") ||
        id.endsWith("_flower") || id.endsWith("_tulip") ||
        id.endsWith("_roots") || id.endsWith("_sprouts") ||
        id.includes("coral") || id.includes("cave_vines");
}

// Vegetação aquática: se ela é a primeira coisa da coluna, a
// coluna é água (kelp/seagrass substituem os blocos de água, então
// varrer atravessando a vegetação chegava no fundo de areia e a
// amostra contava como "terra" no fundo do oceano — Atlântida
// 1.4.2/1.4.3/1.4.4).
const VEGETACAO_AQUATICA = new Set([
    "minecraft:kelp", "minecraft:seagrass", "minecraft:tall_seagrass",
    "minecraft:sea_pickle", "minecraft:lily_pad"
]);
function ehVegetacaoAquatica(id) {
    return VEGETACAO_AQUATICA.has(id) || id.includes("coral");
}

// Altura do chão em (x,z): { y, id } (Y do primeiro bloco livre
// acima do solo), { agua:true, y } se a superfície é água/lava
// (y = primeiro bloco livre acima dela), ou null se o
// chunk não está carregado.
//
// NÃO começar a varredura no getTopmostBlock: o heightmap pode
// devolver o fundo do oceano (líquido não conta como topo), e aí
// a água acima nunca era vista — baseY nascia na mediana do fundo
// (~y45) e a plataforma/ilha inteira era gerada submersa, com as
// casas por cima (bug 1.4.4, vila a -840,911). A varredura começa
// em max(topo, 100): acima do nível do mar (62) com folga, e o
// topo real manda em montanha alta.
function alturaChao(dim, x, z) {
    try {
        let topoY = 319;
        try {
            const topo = dim.getTopmostBlock({ x, z });
            if (!topo) return null; // chunk descarregado
            topoY = Math.min(319, topo.location.y);
        } catch (e) { /* sem getTopmostBlock: varre de 319 */ }
        const inicioY = Math.max(topoY, 100);
        for (let y = inicioY; y > -60; y--) {
            const b = dim.getBlock({ x, y, z });
            if (!b) return null;
            if (b.isAir) continue;
            const id = b.typeId;
            // Água/lava com o Y do primeiro bloco livre acima dela:
            // a avaliação usa isso para o piso da vila nunca nascer
            // no nível/abaixo da superfície (vila inundada da 1.4.2).
            if (id === "minecraft:water" || id === "minecraft:lava") return { agua: true, y: y + 1 };
            if (ehVegetacaoAquatica(id)) return { agua: true, y: Math.max(y + 1, 63) };
            if (ehVegetacao(id)) continue;
            return { y: y + 1, id };
        }
    } catch (e) { return null; }
    return null;
}

function biomaDoCentro(dim, x, z) {
    try {
        const bioma = dim.getBiome({ x, y: 64, z });
        return bioma ? String(bioma.id) : "";
    } catch (e) {
        return ""; // sem API de bioma: o terreno decide
    }
}

// Conta sinais de construção (jogador ou vila vanilla) na área da
// vila, para não construir por cima de ninguém. Um sinal isolado
// (baú de ruína, cama de iglu) não bloqueia; vários, sim.
function contarSinaisConstrucao(dim, cx, baseY, cz) {
    let sinais = 0;
    for (let dx = -32; dx <= 32; dx += 2) {
        for (let dz = -32; dz <= 32; dz += 2) {
            for (let dy = -1; dy <= 6; dy += 2) {
                try {
                    const b = dim.getBlock({ x: cx + dx, y: baseY + dy, z: cz + dz });
                    if (b && ehSinalConstrucao(b.typeId)) sinais++;
                } catch (e) { /* chunk na borda: ignora */ }
            }
        }
    }
    return sinais;
}

// Avalia um ponto candidato por maioria (ver avaliarAmostras em
// vilas-logica.js). Retorna { ok, baseY, detalhe } ou
// { ok:false, motivo:"esperar"|"rejeitar", detalhe } — o detalhe
// vai para o chat para o jogador saber por que o ponto mudou.
function avaliarTerreno(dim, cx, cz, plano) {
    const pontos = [{ x: cx, z: cz }];
    for (let dx = -32; dx <= 32; dx += 8) {
        for (let dz = -32; dz <= 32; dz += 8) {
            if (dx === 0 && dz === 0) continue;
            if (Math.hypot(dx, dz) > 34) continue;
            pontos.push({ x: cx + dx, z: cz + dz });
        }
    }
    // 1.4.3: cada lote (casa e praça) é amostrado em grade 3x3 —
    // maioria de terra no raio inteiro não basta se os lotes estão
    // dentro de um lago (vila inundada da 1.4.2).
    const amostrasCasas = plano.casas.map((casa) => {
        const hx = cx + Math.round(Math.cos(casa.angulo) * casa.raio);
        const hz = cz + Math.round(Math.sin(casa.angulo) * casa.raio);
        pontos.push({ x: hx, z: hz });
        const lote = [];
        for (const dx of [-3, 0, 3])
            for (const dz of [-3, 0, 3])
                lote.push(alturaChao(dim, hx + dx, hz + dz));
        return lote;
    });
    const amostrasPraca = [];
    for (const dx of [-4, 0, 4])
        for (const dz of [-4, 0, 4])
            amostrasPraca.push(alturaChao(dim, cx + dx, cz + dz));
    const amostras = pontos.map((p) => alturaChao(dim, p.x, p.z));
    const previa = avaliarAmostras(amostras, {
        biomaCentro: biomaDoCentro(dim, cx, cz),
        amostrasCasas,
        amostrasPraca,
        terraformar: true // 1.4.4: gera o terreno, não procura terra perfeita
    });
    if (!previa.ok) return previa;
    // Só varre construção se o terreno em si já passou.
    const sinais = contarSinaisConstrucao(dim, cx, previa.baseY, cz);
    if (sinais >= 3) {
        return { ok: false, motivo: "rejeitar", detalhe: `construcao perto (${sinais} sinais)` };
    }
    return previa;
}

// ---------- Construção (bloco a bloco) ----------

// Coletor de blocos: último bloco colocado numa posição vence
// (caminho primeiro, casa por cima). A fila é aplicada aos poucos.
class Construtor {
    constructor(dim) {
        this.dim = dim;
        this.blocos = new Map(); // "x,y,z" -> [x,y,z,id,estados]
        this.nascimentos = [];   // posições dos Perigos moradores
    }
    por(x, y, z, id, estados, condicional) {
        // condicional "preencher": só coloca se o bloco atual não
        // for chão sólido natural (plataforma em terra não
        // reescreve o que já está certo; na água preenche tudo).
        this.blocos.set(`${x},${y},${z}`, [x, y, z, id, estados, condicional]);
    }
    caixa(x1, y1, z1, x2, y2, z2, id, estados) {
        for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++)
            for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++)
                for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++)
                    this.por(x, y, z, id, estados);
    }
    aplicar(aoTerminar) {
        let fila = [...this.blocos.values()];
        let rodadasEspera = 0;
        // Estatísticas para o debug no chat e para a verificação
        // entre fases: plataforma que "aplicou" 0 blocos não pode
        // passar despercebida (Atlântida 1.4.4 foi silenciosa).
        const stats = { aplicados: 0, pulados: 0, falhas: 0, esperas: 0, total: fila.length };
        const passo = () => {
            const pendentes = [];
            const lote = fila.splice(0, 2000); // plataforma tem dezenas de milhares de blocos condicionais
            for (const [x, y, z, id, estados, condicional] of lote) {
                try {
                    const bloco = this.dim.getBlock({ x, y, z });
                    if (!bloco) {
                        // Chunk descarregado NÃO pula o bloco (isso
                        // deixava buraco em telhado/parede): ele volta
                        // para a fila e é tentado de novo quando o
                        // chunk recarregar.
                        pendentes.push([x, y, z, id, estados, condicional]);
                        continue;
                    }
                    if (bloco.typeId === id) { stats.pulados++; continue; } // já está certo
                    if (condicional === "preencher" && ehChaoSolido(bloco.typeId)) { stats.pulados++; continue; }
                    if (estados) {
                        try {
                            bloco.setPermutation(BlockPermutation.resolve(id, estados));
                            stats.aplicados++;
                            continue;
                        } catch (e) { /* estado não existe nesta versão: cai para o bloco puro */ }
                    }
                    bloco.setType(id);
                    stats.aplicados++;
                } catch (e) { stats.falhas++; /* bloco individual falhou: a vila continua */ }
            }
            fila = fila.concat(pendentes);
            if (fila.length === 0) {
                aoTerminar(stats);
            } else if (pendentes.length === lote.length && lote.length > 0) {
                // Nada avançou: tudo em chunk descarregado. Espera o
                // jogador voltar (até ~5 min) em vez de desistir e
                // deixar a vila pela metade.
                rodadasEspera++;
                stats.esperas++;
                if (rodadasEspera > 60) {
                    stats.falhas += fila.length;
                    aoTerminar(stats);
                } else {
                    system.runTimeout(passo, 100);
                }
            } else {
                rodadasEspera = 0;
                system.runTimeout(passo, 1);
            }
        };
        passo();
    }
}

const TABUA = "minecraft:cherry_planks";
const TRONCO = "minecraft:cherry_log";
const TRONCO_DESCASCADO = "minecraft:stripped_cherry_log";
const ESCADA = "minecraft:cherry_stairs";
const LAJE = "minecraft:cherry_slab";
const CERCA = "minecraft:cherry_fence";
const FOLHAS = "minecraft:cherry_leaves";
const VIDRO = "minecraft:glass_pane";
const PORTA = "minecraft:cherry_door";
const ALCAPAO = "minecraft:cherry_trapdoor";
// Bancadas de trabalho (profissões dos aldeões), uma por casa em
// rodízio determinístico: o aldeão reivindica a bancada livre e
// ganha a profissão dela, igual a vila vanilla.
const BANCADAS = [
    "minecraft:composter",       // fazendeiro
    "minecraft:smithing_table",  // ferreiro de ferramentas
    "minecraft:cartography_table", // cartógrafo
    "minecraft:lectern",         // bibliotecário
    "minecraft:barrel",          // pescador
    "minecraft:fletching_table", // flecheiro
    "minecraft:stonecutter",     // pedreiro
    "minecraft:grindstone",      // armeiro
    "minecraft:loom"             // pastor
];

// Direção de escada (weirdo_direction) para cada frente local:
// frente -Z local; a escada do telhado sobe em direção à cumeeira.
function escadaPara(rotacao, lado) {
    // lado: "frente" (z mínimo local) sobe para +Z local;
    //       "fundo" (z máximo local) sobe para -Z local;
    //       "esquerda" (x mínimo) sobe para +X; "direita" para -X.
    // weirdo_direction: 0=leste(+X) 1=oeste(-X) 2=sul(+Z) 3=norte(-Z)
    const base = { frente: 2, fundo: 3, esquerda: 0, direita: 1 }[lado];
    const ordem = [3, 0, 2, 1]; // norte -> leste -> sul -> oeste (giro horário visto de cima)
    const idx = ordem.indexOf(base);
    return { weirdo_direction: ordem[(idx + rotacao) % 4], upside_down_bit: false };
}

function portaPara(rotacao) {
    // direction da porta: 0=leste 1=sul 2=oeste 3=norte (aproximado;
    // se a versão discordar, o fallback coloca a porta pura).
    return [3, 0, 1, 2][rotacao % 4];
}

// Constrói uma casa centrada em (cx, baseY, cz), frente virada para
// a praça conforme `rotacao`. Coordenadas locais: frente = -Z.
function construirCasa(c, modelo, cx, baseY, cz, rotacao, rng, indice = 0) {
    const P = (lx, ly, lz, id, estados) => {
        const r = rotacionar(lx, lz, rotacao);
        c.por(cx + r.x, baseY + ly, cz + r.z, id, estados);
    };
    const caixaLocal = (x1, y1, z1, x2, y2, z2, id, estados) => {
        for (let lx = Math.min(x1, x2); lx <= Math.max(x1, x2); lx++)
            for (let ly = Math.min(y1, y2); ly <= Math.max(y1, y2); ly++)
                for (let lz = Math.min(z1, z2); lz <= Math.max(z1, z2); lz++)
                    P(lx, ly, lz, id, estados);
    };

    const dims = {
        pequena: { w: 5, d: 5, h: 3 },
        varanda: { w: 7, d: 6, h: 3 },
        loja: { w: 7, d: 6, h: 3 },
        torre: { w: 5, d: 5, h: 8 }
    }[modelo];
    const hx = Math.floor(dims.w / 2);
    const hzMin = -Math.floor(dims.d / 2);
    const hzMax = hzMin + dims.d - 1;
    const h = dims.h;

    // Fundação profunda (1.4.2): a avaliação aceita colina, então
    // preenche 10 blocos embaixo do piso — casa em encosta fica
    // apoiada em terra em vez de flutuar — e limpa o volume da
    // casa (árvore, planta, encosta enterrando a parede).
    caixaLocal(-hx, -10, hzMin, hx, -1, hzMax, "minecraft:dirt");
    caixaLocal(-hx - 1, 0, hzMin - 1, hx + 1, h + 3, hzMax + 1, "minecraft:air");
    // Piso de tábua de cerejeira
    caixaLocal(-hx, 0, hzMin, hx, 0, hzMax, TABUA);

    // Paredes: tábua, com troncos nos cantos
    for (let ly = 1; ly <= h; ly++) {
        for (let lx = -hx; lx <= hx; lx++) {
            P(lx, ly, hzMin, TABUA);
            P(lx, ly, hzMax, TABUA);
        }
        for (let lz = hzMin; lz <= hzMax; lz++) {
            P(-hx, ly, lz, TABUA);
            P(hx, ly, lz, TABUA);
        }
    }
    for (const [lx, lz] of [[-hx, hzMin], [hx, hzMin], [-hx, hzMax], [hx, hzMax]]) {
        caixaLocal(lx, 0, lz, lx, h, lz, TRONCO, { pillar_axis: "y" });
    }

    // Janelas (1.4.6, planoJanelas): nenhum painel colado na
    // porta — bloco sólido entre janela e porta, senão o vidro
    // não fecha. Peitoril de laje de cerejeira embaixo de cada
    // painel, do lado de fora.
    for (const jan of planoJanelas(modelo, dims.w, dims.d, h)) {
        P(jan.lx, jan.ly, jan.lz, VIDRO);
        const fora = { frente: [0, -1], fundo: [0, 1], esquerda: [-1, 0], direita: [1, 0] }[jan.parede];
        P(jan.lx + fora[0], jan.ly - 1, jan.lz + fora[1], LAJE);
    }

    // Porta de cerejeira na frente de TODAS as casas (1.4.6: a
    // loja também — aldeão precisa entrar para reivindicar cama
    // e bancada; frente aberta com balcão não deixava).
    P(0, 1, hzMin, PORTA,
        { direction: portaPara(rotacao), door_hinge_bit: false, open_bit: false, upper_block_bit: false });
    P(0, 2, hzMin, PORTA,
        { direction: portaPara(rotacao), door_hinge_bit: false, open_bit: false, upper_block_bit: true });
    if (modelo === "loja") {
        // Toldo inclinado de escadas de cerejeira sobre a porta,
        // apoiado em cercas — sem a laje gigante de antes.
        for (let lx = -2; lx <= 2; lx++) {
            P(lx, h + 1, hzMin - 1, ESCADA, escadaPara(rotacao, "frente"));
        }
        P(-2, h, hzMin - 1, CERCA);
        P(2, h, hzMin - 1, CERCA);
        // Vitrine: barris e baú ao lado da porta, por fora.
        P(-hx, 1, hzMin - 1, "minecraft:barrel", { pillar_axis: "y" });
        P(hx, 1, hzMin - 1, "minecraft:chest");
    }

    // Escada de cerejeira na porta (planoEscadaPorta): piso 1
    // bloco acima do terreno não se entra pulando — aldeão
    // também não. O caminho termina na base da escada.
    for (const degrau of planoEscadaPorta(modelo, dims.d)) {
        if (degrau.tipo === "escada") {
            P(degrau.lx, degrau.ly, degrau.lz, ESCADA, escadaPara(rotacao, degrau.lado));
        } else {
            P(degrau.lx, degrau.ly, degrau.lz, LAJE);
        }
    }

    // Varanda proporcional (1.4.6): deck de 2 de profundidade,
    // postes de cerca até o beiral do telhado (sem cobertura de
    // laje própria flutuando), grade nas laterais com abertura
    // no meio para a escada.
    if (modelo === "varanda") {
        caixaLocal(-hx, 0, hzMin - 2, hx, 0, hzMin - 1, TABUA);
        caixaLocal(-hx, -10, hzMin - 2, hx, -1, hzMin - 1, "minecraft:dirt");
        for (const lx of [-hx, hx]) {
            caixaLocal(lx, 1, hzMin - 2, lx, h + 1, hzMin - 2, CERCA);
            P(lx, 1, hzMin - 1, CERCA); // grade lateral do deck
        }
        for (let lx = -hx; lx <= hx; lx++) {
            if (lx === 0) continue; // abertura da escada
            P(lx, 1, hzMin - 2, CERCA);
        }
        P(0, h, hzMin - 2, "minecraft:lantern", { hanging_bit: true });
    }

    // Telhado pelo plano puro (planoTelhado em vilas-logica.js):
    // TODAS as fileiras entre beiral e cumeeira têm célula. A
    // 1.4.2 só colocava beiral + fileira da parede + cumeeira e as
    // fileiras internas faltavam — telhado com buracos. Estados de
    // escada do Bedrock: weirdo_direction + upside_down_bit; laje
    // pura já nasce embaixo (bottom), que é o que o telhado quer.
    for (const cel of planoTelhado(modelo, dims.w, dims.d, h)) {
        if (cel.tipo === "escada") {
            P(cel.lx, cel.ly, cel.lz, ESCADA, escadaPara(rotacao, cel.lado));
        } else if (cel.tipo === "laje") {
            P(cel.lx, cel.ly, cel.lz, LAJE);
        } else {
            P(cel.lx, cel.ly, cel.lz, TABUA);
        }
    }
    if (modelo === "torre") {
        // Piso do topo + grade da varanda (o telhado-pirâmide veio
        // do plano acima; a grade fica fora dele de propósito).
        caixaLocal(-hx, h + 1, hzMin, hx, h + 1, hzMax, TABUA);
        for (let lx = -hx - 1; lx <= hx + 1; lx++) {
            P(lx, h + 2, hzMin - 1, CERCA);
            P(lx, h + 2, hzMax + 1, CERCA);
        }
        for (let lz = hzMin - 1; lz <= hzMax + 1; lz++) {
            P(-hx - 1, h + 2, lz, CERCA);
            P(hx + 1, h + 2, lz, CERCA);
        }
        for (const [lx, lz] of [[-hx - 1, hzMin - 1], [hx + 1, hzMin - 1], [-hx - 1, hzMax + 1], [hx + 1, hzMax + 1]]) {
            P(lx, h + 3, lz, "minecraft:lantern", { hanging_bit: false });
        }
        P(0, h + 6, 0, TRONCO_DESCASCADO, { pillar_axis: "y" });
        P(0, h + 7, 0, "minecraft:lantern", { hanging_bit: false });
        // Escada interna até o topo
        for (let ly = 1; ly <= h + 1; ly++) {
            P(hx - 1, ly, hzMax - 1, "minecraft:ladder", { facing_direction: 4 });
        }
        caixaLocal(hx - 1, h + 1, hzMax - 1, hx - 1, h + 1, hzMax - 1, "minecraft:air");
    }

    // Interior de vila normal (1.4.6): cama de verdade (aldeão
    // reivindica para dormir/morar), bancada de trabalho (dá a
    // profissão), mesa e cadeira de cerejeira, lamparina.
    // Cama: pé em hzMax-2, cabeceira em hzMax-1 (direction gira
    // com a casa; fallback coloca a cama pura).
    const dirCama = [0, 1, 2, 3][rotacao % 4];
    P(-hx + 1, 1, hzMax - 2, "minecraft:bed",
        { color: 6, head_piece_bit: false, direction: dirCama });
    P(-hx + 1, 1, hzMax - 1, "minecraft:bed",
        { color: 6, head_piece_bit: true, direction: dirCama });
    P(0, h, 0, "minecraft:lantern", { hanging_bit: true });
    const bancada = BANCADAS[indice % BANCADAS.length];
    P(hx - 1, 1, hzMax - 1, bancada,
        bancada === "minecraft:barrel" ? { pillar_axis: "y" } : undefined);
    if (modelo === "loja") {
        P(hx - 1, 2, hzMax - 1, "minecraft:barrel", { pillar_axis: "y" });
        P(-hx + 1, 1, hzMin + 1, "minecraft:chest");
        P(hx - 1, 1, hzMin + 1, "minecraft:crafting_table");
    } else if (modelo !== "torre") {
        // Mesinha: cerca + placa de pressão de cerejeira, cadeira
        // de escada de cerejeira virada para ela.
        P(-hx + 1, 1, hzMin + 1, CERCA);
        P(-hx + 1, 2, hzMin + 1, "minecraft:cherry_pressure_plate");
        P(-hx + 2, 1, hzMin + 1, ESCADA, escadaPara(rotacao, "esquerda"));
    }

    // Pétalas rosas na frente da casa
    for (let i = 0; i < 4; i++) {
        const lx = Math.floor((rng() * 2 - 1) * hx);
        // No chão (ly 0 = sobre o terreno); na varanda, sobre o deck.
        P(lx, modelo === "varanda" ? 1 : 0, hzMin - 1 - Math.floor(rng() * 2), "minecraft:pink_petals");
    }

    // Morador(es): um por casa, dois na loja — aldeão normal
    // quase sempre; Perigo só no sorteio raro (sorteioMoradores,
    // aplicado em construirVila sobre esta lista).
    const moradores = modelo === "loja" ? 2 : 1;
    for (let i = 0; i < moradores; i++) {
        const r = rotacionar(i === 0 ? 0 : 1, 0, rotacao);
        c.nascimentos.push({ x: cx + r.x + 0.5, y: baseY + 1, z: cz + r.z + 0.5 });
    }
    // Ponto da porta (para o caminho até a praça)
    const porta = rotacionar(0, modelo === "varanda" ? hzMin - 4 : hzMin - 2, rotacao);
    return { portaX: cx + porta.x, portaZ: cz + porta.z };
}

function construirCerejeira(c, x, baseY, z, rng) {
    // Copa arredondada em camadas (1.4.6: antes era um cubo de
    // folhas): camadas largas embaixo com cantos cortados,
    // estreitando até um topo em cruz; galhos de tronco saindo
    // na diagonal.
    const altura = 4 + Math.floor(rng() * 2);
    c.caixa(x, baseY - 6, z, x, baseY - 1, z, "minecraft:dirt");
    c.caixa(x, baseY, z, x, baseY + altura - 1, z, TRONCO, { pillar_axis: "y" });
    for (const [dx, dz] of [[1, 0], [-1, 1], [0, -1]]) {
        if (rng() < 0.7) c.por(x + dx, baseY + altura - 2, z + dz, TRONCO, { pillar_axis: "x" });
    }
    const camadas = [
        { dy: -2, raio: 2 }, { dy: -1, raio: 2 },
        { dy: 0, raio: 1 }, { dy: 1, raio: 1 }
    ];
    for (const { dy, raio } of camadas) {
        for (let dx = -raio; dx <= raio; dx++) {
            for (let dz = -raio; dz <= raio; dz++) {
                const dist = Math.hypot(dx, dz);
                if (dist > raio + 0.4) continue; // corta os cantos: redonda
                if (dx === 0 && dz === 0 && dy < 0) continue;
                if (dist > raio - 0.4 && rng() < 0.35) continue; // borda irregular
                c.por(x + dx, baseY + altura + dy, z + dz, FOLHAS, { persistent_bit: true });
            }
        }
    }
    c.por(x, baseY + altura + 2, z, FOLHAS, { persistent_bit: true });
    for (let i = 0; i < 5; i++) {
        c.por(x + Math.floor((rng() * 2 - 1) * 3), baseY, z + Math.floor((rng() * 2 - 1) * 3),
            "minecraft:pink_petals");
    }
}

function construirPoste(c, x, baseY, z) {
    c.por(x, baseY, z, CERCA);
    c.por(x, baseY + 1, z, CERCA);
    c.por(x, baseY + 2, z, "minecraft:lantern", { hanging_bit: false });
}

// Caminho de cascalho (2 de largura) da praça até a porta da casa,
// nivelado no baseY da vila.
function construirCaminho(c, x1, z1, x2, z2, baseY, rng) {
    const passos = Math.max(Math.abs(x2 - x1), Math.abs(z2 - z1));
    for (let i = 0; i <= passos; i++) {
        const t = passos === 0 ? 0 : i / passos;
        const x = Math.round(x1 + (x2 - x1) * t);
        const z = Math.round(z1 + (z2 - z1) * t);
        for (const [dx, dz] of [[0, 0], [1, 0], [0, 1]]) {
            c.caixa(x + dx, baseY - 8, z + dz, x + dx, baseY - 2, z + dz, "minecraft:dirt");
            c.por(x + dx, baseY - 1, z + dz, rng() < 0.7 ? "minecraft:gravel" : "minecraft:grass_path");
            c.caixa(x + dx, baseY, z + dz, x + dx, baseY + 2, z + dz, "minecraft:air");
        }
    }
}

// Plantação de vila normal (1.4.6): canteiros de terra arada com
// cultivo, água no meio, cerca de cerejeira em volta com portão,
// composteira (bancada do fazendeiro) e fardos de feno.
function construirPlantacao(c, cx, baseY, cz, rng) {
    const cultivos = ["minecraft:wheat", "minecraft:carrots",
        "minecraft:potatoes", "minecraft:beetroot"];
    const cultivo = cultivos[Math.floor(rng() * cultivos.length)];
    for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
            const borda = Math.abs(dx) === 3 || Math.abs(dz) === 3;
            c.caixa(cx + dx, baseY - 6, cz + dz, cx + dx, baseY - 2, cz + dz, "minecraft:dirt");
            if (borda) {
                c.por(cx + dx, baseY - 1, cz + dz, "minecraft:grass_block");
                if (!(dz === -3 && dx === 0)) {
                    c.por(cx + dx, baseY, cz + dz, CERCA);
                } else {
                    c.por(cx + dx, baseY, cz + dz, "minecraft:cherry_fence_gate");
                }
            } else if (dx === 0 && dz === 0) {
                c.por(cx + dx, baseY - 1, cz + dz, "minecraft:water");
                c.por(cx + dx, baseY, cz + dz, LAJE);
            } else {
                c.por(cx + dx, baseY - 1, cz + dz, "minecraft:farmland");
                c.por(cx + dx, baseY, cz + dz, cultivo);
            }
        }
    }
    c.por(cx + 4, baseY, cz + 3, "minecraft:composter");
    c.por(cx - 4, baseY, cz + 3, "minecraft:hay_block", { pillar_axis: "y" });
    c.por(cx - 4, baseY + 1, cz + 3, "minecraft:hay_block", { pillar_axis: "y" });
}

// Chão sólido natural: a plataforma não precisa reescrever.
const CHAO_SOLIDO = new Set([
    "minecraft:dirt", "minecraft:grass_block", "minecraft:stone",
    "minecraft:deepslate", "minecraft:sand", "minecraft:red_sand",
    "minecraft:gravel", "minecraft:clay", "minecraft:coarse_dirt",
    "minecraft:podzol", "minecraft:mycelium", "minecraft:moss_block",
    "minecraft:dirt_path", "minecraft:grass_path", "minecraft:sandstone",
    "minecraft:terracotta", "minecraft:bedrock", "minecraft:obsidian",
    "minecraft:packed_ice", "minecraft:blue_ice", "minecraft:snow"
]);
function ehChaoSolido(id) {
    return CHAO_SOLIDO.has(id) || id.endsWith("_terracotta") ||
        id.endsWith("_stone") || id.includes("deepslate");
}

// Plataforma de terreno da vila (1.4.4): disco de raio 42 com
// núcleo plano e borda em rampa (planoPlataforma), grama por
// cima, terra/pedra embaixo e limpeza de água/árvore acima do
// núcleo. Na água vira ilha: o fundo desce em cone
// (profundidadePlataforma). Tudo condicional: bloco que já é
// chão sólido (ou já é ar, na limpeza) não é reescrito — em
// terra firme a plataforma quase só apara o relevo; na água
// preenche a ilha inteira. Praça/caminhos/casas são colocados
// depois e vencem onde encostam.
function construirPlataforma(c, cx, baseY, cz, ilha, forcar = false) {
    // forcar: sem condicional — coluna de água é preenchida com
    // terra até baseY-2 e grama em baseY-1 explicitamente, mesmo
    // se algo sólido estranho estiver no caminho. Usado na
    // segunda tentativa quando a verificação reprova a primeira.
    const condicional = forcar ? undefined : "preencher";
    for (const col of planoPlataforma()) {
        const x = cx + col.dx;
        const z = cz + col.dz;
        const topoY = baseY + col.topo;
        const profundidade = profundidadePlataforma(col.dist, ilha);
        for (let y = topoY - profundidade; y < topoY; y++) {
            c.por(x, y, z,
                y < topoY - 4 ? "minecraft:stone" : "minecraft:dirt",
                undefined, condicional);
        }
        c.por(x, topoY, z, "minecraft:grass_block", undefined, condicional);
        // Limpa o que estiver acima do núcleo (árvore, água rasa,
        // encosta): as casas têm limpeza própria, isto é para a
        // praça/caminhos/gramado nascerem livres.
        if (col.dist <= 36) {
            for (let y = baseY; y <= baseY + 8; y++) {
                c.por(x, y, z, "minecraft:air");
            }
        }
    }
}

function construirVila(dim, candidata, baseY, ilha = false, opcoes = {}) {
    const plano = planoDaVila(candidata.semente);
    const rng = rngDaSemente(candidata.semente ^ 0x9e3779b9);
    const c = new Construtor(dim);
    const cx = candidata.x;
    const cz = candidata.z;

    // Terreno primeiro: a vila sempre senta em terra gerada.
    // Na construção em fases a plataforma vai num Construtor
    // separado e as casas só entram depois da verificação seca.
    if (opcoes.plataforma !== false) {
        construirPlataforma(c, cx, baseY, cz, ilha, opcoes.forcarPlataforma);
    }

    // Praça central: disco de cascalho com fonte de tronco de cerejeira
    for (let dx = -6; dx <= 6; dx++) {
        for (let dz = -6; dz <= 6; dz++) {
            if (dx * dx + dz * dz > 42) continue;
            c.caixa(cx + dx, baseY - 8, cz + dz, cx + dx, baseY - 2, cz + dz, "minecraft:dirt");
            c.por(cx + dx, baseY - 1, cz + dz, rng() < 0.75 ? "minecraft:gravel" : TABUA);
            c.por(cx + dx, baseY, cz + dz, "minecraft:air");
            c.por(cx + dx, baseY + 1, cz + dz, "minecraft:air");
            c.por(cx + dx, baseY + 2, cz + dz, "minecraft:air");
        }
    }
    // Fonte: anel de tronco descascado com água e lamparina no meio
    for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
            if (dx === 0 && dz === 0) continue;
            c.por(cx + dx, baseY, cz + dz, TRONCO_DESCASCADO, { pillar_axis: "y" });
        }
    }
    c.por(cx, baseY, cz, "minecraft:water");
    c.por(cx, baseY + 1, cz, CERCA);
    c.por(cx, baseY + 2, cz, "minecraft:lantern", { hanging_bit: false });
    // Sino da vila (1.4.6) num poste de tronco na borda da praça:
    // ponto de encontro dos aldeões, igual à vila vanilla.
    c.por(cx + 4, baseY, cz, TRONCO, { pillar_axis: "y" });
    c.por(cx + 4, baseY + 1, cz, TRONCO, { pillar_axis: "y" });
    c.por(cx + 4, baseY + 2, cz, "minecraft:bell");
    for (const [dx, dz] of [[-6, -6], [6, -6], [-6, 6], [6, 6]]) {
        construirPoste(c, cx + dx, baseY, cz + dz);
    }

    // Cerejeiras decorativas entre as casas (antes das casas, para a
    // limpeza do volume da casa não deixar folha dentro dela)
    for (let i = 0; i < plano.casas.length; i++) {
        const ang = plano.casas[i].angulo + Math.PI / plano.casas.length;
        const raio = 14 + Math.floor(rng() * 6);
        construirCerejeira(c,
            cx + Math.round(Math.cos(ang) * raio), baseY,
            cz + Math.round(Math.sin(ang) * raio), rng);
    }

    // Plantações entre a praça e as casas (antes dos caminhos,
    // que podem passar na borda sem apagar o canteiro).
    for (const angFarm of [plano.casas[0].angulo + Math.PI / plano.casas.length,
                           plano.casas[0].angulo + Math.PI + Math.PI / plano.casas.length]) {
        construirPlantacao(c,
            cx + Math.round(Math.cos(angFarm) * 13), baseY,
            cz + Math.round(Math.sin(angFarm) * 13), rng);
    }

    // Caminhos primeiro, casas por cima: assim o caminho nunca apaga
    // a porta/parede da casa (último bloco na posição vence).
    const posicoes = plano.casas.map((casa) => ({
        casa,
        hx: cx + Math.round(Math.cos(casa.angulo) * casa.raio),
        hz: cz + Math.round(Math.sin(casa.angulo) * casa.raio)
    }));
    for (const { casa, hx, hz } of posicoes) {
        const profundidade = casa.modelo === "pequena" || casa.modelo === "torre" ? 5 : 6;
        const porta = rotacionar(0,
            casa.modelo === "varanda" ? -Math.floor(profundidade / 2) - 4
                                      : -Math.floor(profundidade / 2) - 2,
            casa.rotacao);
        construirCaminho(c,
            cx + Math.round(Math.cos(casa.angulo) * 5),
            cz + Math.round(Math.sin(casa.angulo) * 5),
            hx + porta.x, hz + porta.z, baseY, rng);
        // Poste no meio do caminho
        construirPoste(c,
            cx + Math.round(Math.cos(casa.angulo) * (casa.raio / 2)) + 2,
            baseY,
            cz + Math.round(Math.sin(casa.angulo) * (casa.raio / 2)));
    }
    posicoes.forEach(({ casa, hx, hz }, i) => {
        construirCasa(c, casa.modelo, hx, baseY, hz, casa.rotacao, rng, i);
    });
    // Quem mora: aldeão normal quase sempre, Perigo raro (15%).
    const tipos = sorteioMoradores(candidata.semente, c.nascimentos.length);
    c.nascimentos.forEach((n, i) => { n.tipo = tipos[i]; });

    return c;
}

// Verificação seca pós-plataforma: centro e lote de cada casa
// precisam ter chão sólido (não água/lava/ar) em baseY-1 e nada
// de água/lava em baseY (piso). Sem isso, casa nenhuma é colocada.
function verificarPlataforma(dim, candidata, baseY) {
    const plano = planoDaVila(candidata.semente);
    const pontos = [{ x: candidata.x, z: candidata.z }];
    for (const casa of plano.casas) {
        pontos.push({
            x: candidata.x + Math.round(Math.cos(casa.angulo) * casa.raio),
            z: candidata.z + Math.round(Math.sin(casa.angulo) * casa.raio)
        });
    }
    let secos = 0;
    const problemas = [];
    for (const p of pontos) {
        try {
            const chao = dim.getBlock({ x: p.x, y: baseY - 1, z: p.z });
            const piso = dim.getBlock({ x: p.x, y: baseY, z: p.z });
            if (!chao || !piso) { problemas.push(`chunk descarregado em (${p.x},${p.z})`); continue; }
            const chaoMolhado = chao.isAir ||
                chao.typeId === "minecraft:water" || chao.typeId === "minecraft:lava";
            const pisoMolhado =
                piso.typeId === "minecraft:water" || piso.typeId === "minecraft:lava";
            if (chaoMolhado || pisoMolhado) {
                problemas.push(`(${p.x},${p.z}) chao=${chao.typeId} piso=${piso.typeId}`);
            } else {
                secos++;
            }
        } catch (e) {
            problemas.push(`erro em (${p.x},${p.z})`);
        }
    }
    return { ok: secos === pontos.length, secos, total: pontos.length, problemas };
}

// Construção em fases (1.4.5): 1) plataforma, 2) verificação
// seca, 3) só então praça/casas. Se a verificação reprovar,
// tenta de novo com preenchimento forçado; reprovando de novo,
// NÃO constrói casa embaixo d'água — chama aoFalhar com o motivo.
// aoTerminar(construtorCasas, statsPlataforma, verificacao)
function construirVilaEmFases(dim, candidata, baseY, ilha, aoTerminar, aoFalhar) {
    const tentarPlataforma = (forcar) => {
        const cPlat = new Construtor(dim);
        construirPlataforma(cPlat, candidata.x, baseY, candidata.z, ilha, forcar);
        cPlat.aplicar((stats) => {
            const verificacao = verificarPlataforma(dim, candidata, baseY);
            if (verificacao.ok) {
                const cCasas = construirVila(dim, candidata, baseY, ilha, { plataforma: false });
                cCasas.aplicar(() => aoTerminar(cCasas, stats, verificacao));
            } else if (!forcar) {
                tentarPlataforma(true);
            } else {
                aoFalhar(stats, verificacao);
            }
        });
    };
    tentarPlataforma(false);
}

function nascerMoradores(dim, construtor, nomeVila) {
    // Vila normal (1.4.6): aldeões vanilla (villager_v2 é o
    // aldeão do Bedrock) que reivindicam cama/bancada e ganham
    // profissão; Perigo só quando o sorteio raro manda.
    let aldeoes = 0, perigos = 0;
    for (const pos of construtor.nascimentos) {
        try {
            if (pos.tipo === "perigo") {
                const perigo = dim.spawnEntity("perigo:villager", pos);
                try { perigo.nameTag = "Perigo"; } catch (e) {}
                try { perigo.addTag("vila_perigo"); } catch (e) {}
                perigos++;
            } else {
                const aldeao = dim.spawnEntity("minecraft:villager_v2", pos);
                try { aldeao.addTag("vila_perigo"); } catch (e) {}
                aldeoes++;
            }
        } catch (e) { reportarErro("vila:nascer_morador", e); }
    }
    return { aldeoes, perigos, total: aldeoes + perigos };
}

// Tenta gerar a vila de uma região (jogador chegou perto do ponto
// atual). Pontos rejeitados pelo terreno avançam a fila e o
// marcador do mapa passa a apontar para o próximo ponto, com aviso
// no chat. Ponto com chunk descarregado NÃO aborta a busca (era o
// bug da vila no mar: o primeiro alternativo longe travava tudo) —
// ele fica como próximo destino e os demais pontos carregados ainda
// são avaliados nesta passada.
function tentarGerarVila(dim, regiaoX, regiaoZ) {
    const chave = `${regiaoX},${regiaoZ}`;
    if (regioesEmConstrucao.has(chave) || regiaoJaResolvida(regiaoX, regiaoZ)) return;
    const reg = carregarRegistro();
    let primeiroEsperar = null;
    let ultimoRejeitado = null;
    let ultimoMotivo = "";
    const motivos = {};
    for (let tentativa = tentativaAtual(regiaoX, regiaoZ); tentativa < MAX_TENTATIVAS_REGIAO; tentativa++) {
        const candidata = candidataDaRegiao(regiaoX, regiaoZ, tentativa, salMundo);
        if (!candidata) return; // região sem vila
        if (!longeDeTudo(candidata.x, candidata.z)) {
            ultimoRejeitado = candidata;
            ultimoMotivo = "perto do spawn/outra vila";
            motivos[ultimoMotivo] = (motivos[ultimoMotivo] || 0) + 1;
            continue;
        }
        const plano = planoDaVila(candidata.semente);
        const avaliacao = avaliarTerreno(dim, candidata.x, candidata.z, plano);
        if (!avaliacao.ok && avaliacao.motivo === "esperar") {
            if (primeiroEsperar === null) primeiroEsperar = tentativa;
            continue;
        }
        if (!avaliacao.ok) {
            ultimoRejeitado = candidata;
            ultimoMotivo = avaliacao.detalhe || "terreno ruim";
            motivos[ultimoMotivo] = (motivos[ultimoMotivo] || 0) + 1;
            continue;
        }

        // Terreno aprovado: registra ANTES de construir para nunca
        // duplicar, mesmo se o mundo fechar no meio da fila.
        regioesEmConstrucao.add(chave);
        delete reg.tentativas[chave];
        const nome = reg.vilas.some((v) => v.nome === candidata.nome)
            ? `${candidata.nome} ${reg.vilas.length + 1}`
            : candidata.nome;
        const vila = {
            nome, x: candidata.x, y: avaliacao.baseY, z: candidata.z,
            // terraformada só vira true depois da verificação seca:
            // se a plataforma falhar, a checagem de inundada tenta
            // reconstruir quando um jogador chegar perto.
            regiaoX, regiaoZ, terraformada: false, semente: candidata.semente
        };
        reg.vilas.push(vila);
        salvarRegistro();
        for (const p of world.getPlayers()) {
            p.sendMessage(`§d§l[Vila do Perigo] §fGerando ${nome}: piso y=${avaliacao.baseY}, nível da água ${avaliacao.nivelAgua === null || avaliacao.nivelAgua === undefined ? "nenhum" : avaliacao.nivelAgua}, água ${avaliacao.pctAgua ?? "?"}% — plataforma primeiro, casas depois 🌸`);
        }

        construirVilaEmFases(dim, candidata, avaliacao.baseY, avaliacao.ilha,
            (construtor, stats, verificacao) => {
                regioesEmConstrucao.delete(chave);
                vila.terraformada = true;
                salvarRegistro();
                const moradores = nascerMoradores(dim, construtor, nome);
                for (const p of world.getPlayers()) {
                    p.sendMessage(`§d§l[Vila do Perigo] §f${nome} construída em (${vila.x}, ${vila.y}, ${vila.z}) — plataforma: ${stats.aplicados} blocos aplicados, ${stats.pulados} pulados, ${stats.falhas} falhas; chão seco ${verificacao.secos}/${verificacao.total}; ${moradores.aldeoes} aldeões morando lá${moradores.perigos > 0 ? ` e ${moradores.perigos} Perigo infiltrado` : ""}, tudo caiu do caminhão! 🌸`);
                }
            },
            (stats, verificacao) => {
                regioesEmConstrucao.delete(chave);
                for (const p of world.getPlayers()) {
                    p.sendMessage(`§d§l[Vila do Perigo] §fA plataforma da ${nome} não secou (seco ${verificacao.secos}/${verificacao.total}: ${verificacao.problemas.slice(0, 3).join("; ")}; aplicados ${stats.aplicados}, pulados ${stats.pulados}, falhas ${stats.falhas}) — casas NÃO foram construídas embaixo d'água. Chegue perto de novo para tentar outra vez 🌸`);
                }
            });
        return;
    }
    if (primeiroEsperar !== null) {
        // Ainda há ponto(s) sem chunk carregado para conferir: o
        // marcador passa a apontar para o primeiro deles.
        const anterior = tentativaAtual(regiaoX, regiaoZ);
        if (primeiroEsperar !== anterior) {
            reg.tentativas[chave] = primeiroEsperar;
            salvarRegistro();
            const proxima = candidataDaRegiao(regiaoX, regiaoZ, primeiroEsperar, salMundo);
            if (proxima && ultimoRejeitado) {
                for (const p of world.getPlayers()) {
                    p.sendMessage(`§d§l[Vila do Perigo] §fO ponto da ${proxima.nome} não servia (${ultimoMotivo}). Novo ponto marcado no mapa: (${proxima.x}, ${proxima.z}) 🌸`);
                }
            }
        }
        return;
    }
    // Todos os 24 pontos conferidos e nenhum serviu: rejeita a
    // região (o mapa para de apontar para cá) e avisa o jogador.
    delete reg.tentativas[chave];
    if (!reg.rejeitadas.includes(chave)) reg.rejeitadas.push(chave);
    salvarRegistro();
    if (ultimoRejeitado) {
        for (const p of world.getPlayers()) {
            const resumo = Object.entries(motivos).map(([m, n]) => `${m} x${n}`).join(", ");
            p.sendMessage(`§d§l[Vila do Perigo] §fNão achei terra firme para a ${ultimoRejeitado.nome} nesta região (${resumo}) — o mapa já aponta para a próxima vila planejada. 🌸`);
        }
    }
}

// Recuperação da vila inundada (QUALQUER versão, inclusive
// 1.4.4 — a marca terraformada não isenta mais: ela era gravada
// antes de construir e a Atlântida 1.4.4 ficou marcada como boa).
// Se uma vila registrada estiver com água na altura do piso,
// reconstrói a MESMA vila (mesmo ponto, mesma semente) sobre
// plataforma/ilha quando um jogador chega perto. Vila em terra
// firme não é tocada — nada de atropelar construção do jogador
// fora da pegada da própria vila inundada. Checagem seca tem
// cooldown de 10 min para não amostrar a cada passada do loop.
function verificarVilasInundadas(dim, player) {
    const reg = carregarRegistro();
    for (const vila of reg.vilas) {
        const chave = `${vila.regiaoX},${vila.regiaoZ}`;
        if (vilasReconstruindo.has(chave)) continue;
        if (Date.now() - (ultimaChecagemInundada.get(chave) || 0) < 600000) continue;
        if (Math.hypot(player.location.x - vila.x, player.location.z - vila.z) > 160) continue;
        // Amostra anéis ao redor da praça: água com superfície na
        // altura do piso (ou acima) = vila inundada.
        let carregadas = 0, molhadas = 0, nivelAgua = -Infinity;
        for (const raio of [10, 16, 22]) {
            for (let i = 0; i < 8; i++) {
                const ang = (i / 8) * Math.PI * 2;
                const a = alturaChao(dim,
                    vila.x + Math.round(Math.cos(ang) * raio),
                    vila.z + Math.round(Math.sin(ang) * raio));
                if (!a) continue;
                carregadas++;
                if (a.agua) {
                    nivelAgua = Math.max(nivelAgua, a.y);
                    if (a.y >= vila.y) molhadas++;
                }
            }
        }
        if (carregadas < 12) continue; // chunk ainda carregando
        if (molhadas / carregadas <= 0.3) {
            ultimaChecagemInundada.set(chave, Date.now()); // seca: não mexe
            continue;
        }
        vilasReconstruindo.add(chave);
        const baseY = Math.max(vila.y, nivelAgua + 2);
        vila.y = baseY;
        vila.terraformada = false; // só volta a true após verificação seca
        salvarRegistro();
        for (const p of world.getPlayers()) {
            p.sendMessage(`§d§l[Vila do Perigo] §fA ${vila.nome} estava inundada — reconstruindo com terreno gerado (ilha/plataforma), piso y=${baseY}, nível da água ${nivelAgua - 1} 🌸`);
        }
        // Moradores antigos saem para não duplicar com os novos.
        try {
            for (const tipo of ["perigo:villager", "minecraft:villager_v2"])
            for (const e of dim.getEntities({
                type: tipo,
                location: { x: vila.x, y: baseY, z: vila.z },
                maxDistance: 48
            })) {
                try { e.remove(); } catch (err) {}
            }
        } catch (e) { /* sem API de entidades: moradores duplicam, vila fica */ }
        const semente = Number.isInteger(vila.semente)
            ? vila.semente
            : candidataDaRegiao(vila.regiaoX, vila.regiaoZ, 0, 0).semente;
        construirVilaEmFases(dim, { x: vila.x, z: vila.z, semente }, baseY, true,
            (construtor, stats, verificacao) => {
                vilasReconstruindo.delete(chave);
                vila.terraformada = true;
                salvarRegistro();
                const moradores = nascerMoradores(dim, construtor, vila.nome);
                for (const p of world.getPlayers()) {
                    p.sendMessage(`§d§l[Vila do Perigo] §f${vila.nome} reconstruída em terra firme (${vila.x}, ${vila.y}, ${vila.z}) — plataforma: ${stats.aplicados} aplicados, ${stats.pulados} pulados, ${stats.falhas} falhas; chão seco ${verificacao.secos}/${verificacao.total}; ${moradores.aldeoes} aldeões de volta${moradores.perigos > 0 ? ` e ${moradores.perigos} Perigo infiltrado` : ""}, sem inundação! 🌸`);
                }
            },
            (stats, verificacao) => {
                vilasReconstruindo.delete(chave);
                ultimaChecagemInundada.set(chave, Date.now());
                for (const p of world.getPlayers()) {
                    p.sendMessage(`§d§l[Vila do Perigo] §fA plataforma da ${vila.nome} não secou (seco ${verificacao.secos}/${verificacao.total}: ${verificacao.problemas.slice(0, 3).join("; ")}; aplicados ${stats.aplicados}, pulados ${stats.pulados}, falhas ${stats.falhas}) — casas NÃO foram reconstruídas embaixo d'água 🌸`);
                }
            });
    }
}

export function iniciarVilas(opcoes) {
    reportarErro = (opcoes && opcoes.reportarErro) || (() => {});
    carregarRegistro();
    // Mesmo padrão da fila de domos pendentes: checagem periódica,
    // sem depender de evento de chunk (que a API não expõe aqui).
    system.runInterval(() => {
        try {
            const dim = world.getDimension("minecraft:overworld");
            for (const player of world.getPlayers()) {
                if (!player.isValid() || player.dimension.id !== "minecraft:overworld") continue;
                verificarVilasInundadas(dim, player);
                const { regiaoX, regiaoZ } = regiaoDe(player.location.x, player.location.z);
                for (let rx = regiaoX - 1; rx <= regiaoX + 1; rx++) {
                    for (let rz = regiaoZ - 1; rz <= regiaoZ + 1; rz++) {
                        if (regiaoJaResolvida(rx, rz)) continue;
                        const cand = candidataDaRegiao(rx, rz, tentativaAtual(rx, rz), salMundo);
                        if (!cand) continue;
                        const dist = Math.hypot(player.location.x - cand.x, player.location.z - cand.z);
                        // Perto do ponto atual da fila (o mesmo que o
                        // mapa mostra): avalia ele e, se o terreno
                        // não servir, os próximos pontos carregados.
                        if (dist <= RAIO_GERACAO_VILA + 50) {
                            tentarGerarVila(dim, rx, rz);
                        }
                    }
                }
            }
        } catch (e) { reportarErro("vila:loop", e); }
    }, 100);
}
