import { world, system, EquipmentSlot, GameMode, ItemStack, BlockPermutation } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";

// Controla erros já reportados para não spammar o chat
const errosReportados = new Set();

function nomeDimensao(id) {
    if (id === "minecraft:overworld") return "Overworld";
    if (id === "minecraft:nether") return "Nether";
    if (id === "minecraft:the_end") return "The End";
    return id;
}

function formatarDistanciaTexto(player, alvoPos, alvoDim) {
    if (player.dimension.id !== alvoDim) return "em outra dimensão";
    const dx = player.location.x - alvoPos.x;
    const dy = player.location.y - alvoPos.y;
    const dz = player.location.z - alvoPos.z;
    return `a ${Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz))} blocos`;
}

function direcaoCardeal(dx, dz) {
    let ang = Math.atan2(dx, -dz);
    if (ang < 0) ang += Math.PI * 2;
    const idx = Math.round(ang / (Math.PI / 4)) % 8;
    return ["N", "NE", "L", "SE", "S", "SO", "O", "NO"][idx];
}

function temItemEquipado(player, itemId) {
    const equipment = player.getComponent("minecraft:equippable");
    if (!equipment) return false;
    const mainhandItem = equipment.getEquipment(EquipmentSlot.Mainhand);
    const offhandItem = equipment.getEquipment(EquipmentSlot.Offhand);
    return (mainhandItem && mainhandItem.typeId === itemId) ||
           (offhandItem && offhandItem.typeId === itemId);
}

// --- Poderes do Superman: itens especiais ---
// IDs dos 2 itens de poder, dados pela Poção do Superman e removidos quando os
// poderes acabam. Só funcionam com a tag "superman_ativo".
const ITEM_CALOR = "calca14:visao_calor";
const ITEM_GELO = "calca14:sopro_congelante";
const ITENS_SUPERMAN = [ITEM_CALOR, ITEM_GELO];

// Verifica se o jogador já tem o item no inventário ou equipado.
function temItemNoInventario(player, itemId) {
    if (temItemEquipado(player, itemId)) return true;
    try {
        const inv = player.getComponent("minecraft:inventory");
        if (!inv || !inv.container) return false;
        for (let i = 0; i < inv.container.size; i++) {
            const it = inv.container.getItem(i);
            if (it && it.typeId === itemId) return true;
        }
    } catch (e) { /* sem inventário acessível: trata como não tem */ }
    return false;
}

// Dá 1 unidade do item ao jogador, se ele ainda não tiver. Retorna true se deu.
function darItemSuperman(player, itemId) {
    try {
        if (temItemNoInventario(player, itemId)) return false;
        const inv = player.getComponent("minecraft:inventory");
        if (inv && inv.container) {
            const sobra = inv.container.addItem(new ItemStack(itemId, 1));
            if (!sobra) return true;
        }
    } catch (e) { reportarErro("superman:dar_item", e); }
    // Fallback via comando caso o inventário esteja cheio/inacessível.
    try { player.runCommandAsync(`give @s ${itemId} 1`); return true; }
    catch (e) { reportarErro("superman:dar_item_give", e); return false; }
}

function reportarErro(contexto, erro) {
    // Silencia erros esperados de chunk não carregado
    if (erro.message && erro.message.includes("not in a chunk currently loaded")) return;
    const chave = `${contexto}:${erro.message}`;
    if (!errosReportados.has(chave)) {
        errosReportados.add(chave);
        for (const p of world.getPlayers()) {
            p.sendMessage(`§c§l[PerigoVillager] Erro em ${contexto}: ${erro.message}`);
        }
    }
}

// ==========================================
// UTILITÁRIO: Coloca/remove bloco de luz invisível nível 15 pela API.
// POR QUE NÃO VIA COMANDO: o código antigo usava
//   setblock x y z light[block_light_level=15] replace air
// que é sintaxe JAVA — no Bedrock o bloco se chama minecraft:light_block e
// o estado teria que ser ["block_light_level"=15]. O comando falhava em
// silêncio (runCommandAsync sem await/checagem) e NENHUMA luz era colocada,
// mas o código registrava a luz como colocada. Por isso o domo nunca
// iluminava à noite, mesmo com a release "com iluminação" instalada.
// Pela API (BlockPermutation.resolve + setPermutation) não há comando para
// falhar, e a função CONFERE o bloco depois de colocar. Só coloca onde há
// ar; retorna true só se o bloco de luz estiver realmente lá.
// ==========================================
function colocarLuzInvisivel(dimension, x, y, z) {
    try {
        const bloco = dimension.getBlock({ x, y, z });
        if (!bloco) return false; // chunk descarregado
        if (bloco.typeId === "minecraft:light_block") return true;
        if (bloco.typeId !== "minecraft:air") return false;
        let perm;
        try {
            perm = BlockPermutation.resolve("minecraft:light_block", { block_light_level: 15 });
        } catch (e) {
            // Estado com outro nome nesta versão: usa o padrão do bloco.
            perm = BlockPermutation.resolve("minecraft:light_block");
        }
        bloco.setPermutation(perm);
        const depois = dimension.getBlock({ x, y, z });
        return !!depois && depois.typeId === "minecraft:light_block";
    } catch (e) { reportarErro("luz:colocar", e); return false; }
}

function removerLuzInvisivel(dimension, x, y, z) {
    try {
        const bloco = dimension.getBlock({ x, y, z });
        if (!bloco) return false; // chunk descarregado
        if (bloco.typeId !== "minecraft:light_block") return true;
        bloco.setType("minecraft:air");
        return true;
    } catch (e) { reportarErro("luz:remover", e); return false; }
}

// ==========================================
// UTILITÁRIO: Flash de luz na posição do monstro
// Coloca um bloco de luz invisível nível 15 por 2 ticks e remove
// ==========================================
function flashLuz(dimension, pos) {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    if (!colocarLuzInvisivel(dimension, x, y, z)) return;
    system.runTimeout(() => {
        removerLuzInvisivel(dimension, x, y, z);
    }, 2);
}

// ==========================================
// UTILITÁRIO: Calcula posição segura para o raio
// Verifica raio de 2 blocos ao redor do mob (horizontal e acima)
// Se tiver bloco sólido próximo, sobe o raio 20 blocos acima
// Se estiver ao ar livre, cai 2 blocos acima normalmente
// ==========================================
function posicaoRaio(dimension, pos) {
    const cx = Math.floor(pos.x);
    const cy = Math.floor(pos.y);
    const cz = Math.floor(pos.z);

    // Verifica blocos num raio de 2 horizontalmente e de 1 a 4 blocos acima
    // (dy começa em 1 para ignorar o chão onde o mob está de pé)
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            for (let dy = 1; dy <= 4; dy++) {
                try {
                    const bloco = dimension.getBlock({ x: cx + dx, y: cy + dy, z: cz + dz });
                    if (bloco && bloco.typeId !== "minecraft:air") {
                        // Bloco sólido próximo — raio cai bem acima para não atingir estrutura
                        return { x: pos.x, y: pos.y + 20, z: pos.z };
                    }
                } catch (e) { reportarErro("posicaoRaio", e); }
            }
        }
    }

    // Área livre — raio cai 2 blocos acima normalmente
    return { x: pos.x, y: pos.y + 2, z: pos.z };
}

// Efeito padrão quando um alvo é atingido pelo raio (usado pela flecha e pelo totem)
function efeitoRaioAlvo(dimension, pos, posRaio) {
    dimension.spawnEntity("minecraft:lightning_bolt", posRaio);
    dimension.spawnParticle("minecraft:huge_explosion_emitter", pos);
    dimension.spawnParticle("minecraft:electric_spark_particle", pos);
    flashLuz(dimension, pos);
    dimension.runCommandAsync(`playsound ambient.weather.thunder @a ${pos.x} ${pos.y} ${pos.z} 1 1`);
    dimension.runCommandAsync(`playsound random.explode @a ${pos.x} ${pos.y} ${pos.z} 1 1`);
}

// ==========================================
// 1. RASTRO E SUPER ATAQUE AUTOMÁTICO (Liberado na Água)
// ==========================================
// Remove a flecha imediatamente quando colide com qualquer bloco ou entidade
world.afterEvents.projectileHitBlock.subscribe((event) => {
    if (event.projectile && event.projectile.typeId === "calca14:fire_arrow") {
        try {
            event.projectile.remove();
        } catch (e) {}
    }
});

world.afterEvents.projectileHitEntity.subscribe((event) => {
    if (event.projectile && event.projectile.typeId === "calca14:fire_arrow") {
        try {
            event.projectile.remove();
        } catch (e) {}
    }
});

system.runInterval(() => {
    const dimensions = ["overworld", "nether", "the_end"];
    for (const dim of dimensions) {
        const arrows = world.getDimension(dim).getEntities({ type: "calca14:fire_arrow" });

        for (const arrow of arrows) {
            try {
                if (!arrow.isValid()) continue;
                if (arrow.location.y >= 320 || arrow.location.y <= -64) continue;

                const vel = arrow.getVelocity();
                if (Math.abs(vel.x) < 0.05 && Math.abs(vel.y) < 0.05 && Math.abs(vel.z) < 0.05) {
                    try { arrow.remove(); } catch (e) {}
                    continue;
                }

                const block = arrow.dimension.getBlock(arrow.location);
                const isInWater = block && (block.typeId === "minecraft:water" || block.typeId === "minecraft:flowing_water");

                if (isInWater) {
                    arrow.runCommandAsync("particle minecraft:bubble_column_up_particle ~ ~ ~");
                    arrow.runCommandAsync("particle minecraft:water_splash_particle ~ ~ ~");
                } else {
                    arrow.runCommandAsync("particle minecraft:basic_flame_particle ~ ~ ~");
                    arrow.runCommandAsync("particle minecraft:lava_particle ~ ~ ~");
                }

                const alvos = arrow.dimension.getEntities({
                    location: arrow.location,
                    maxDistance: 30,
                    families: ["monster"]
                });

                for (const alvosMorte of alvos) {
                    try {
                        if (alvosMorte.location.y >= 320 || alvosMorte.location.y <= -64) continue;
                        if (alvosMorte.typeId === "minecraft:player") continue;

                        const pos = alvosMorte.location;
                        alvosMorte.kill();

                        efeitoRaioAlvo(arrow.dimension, pos, posicaoRaio(arrow.dimension, pos));
                    } catch (e) { reportarErro("fire_arrow:alvo", e); }
                }
            } catch (e) { reportarErro("fire_arrow:arrow", e); }
        }
    }
}, 2);

// ==========================================
// 2. TOTEM DA MORTE (Mão principal ou Offhand — raio 15 blocos)
// ==========================================
system.runInterval(() => {
    for (const player of world.getPlayers()) {
        try {
            if (!temItemEquipado(player, "calca14:totem_morte")) continue;

            if (player.location.y >= 320 || player.location.y <= -64) continue;

            // Partícula discreta só a cada 20 ticks (1 segundo) para não atrapalhar visão
            if (system.currentTick % 20 === 0) {
                player.runCommandAsync("particle minecraft:totem_particle ~ ~1 ~");
            }

            const alvos = player.dimension.getEntities({
                location: player.location,
                maxDistance: 15,
                families: ["monster"]
            });

            const dragoes = player.dimension.getEntities({
                location: player.location,
                maxDistance: 15,
                families: ["dragon"]
            });

            const todosAlvos = [...alvos, ...dragoes];

            for (const alvo of todosAlvos) {
                try {
                    if (alvo.typeId === "minecraft:player") continue;
                    if (alvo.location.y >= 320 || alvo.location.y <= -64) continue;

                    const pos = alvo.location;
                    alvo.kill();

                    efeitoRaioAlvo(player.dimension, pos, posicaoRaio(player.dimension, pos));
                } catch (e) { reportarErro("totem_morte:alvo", e); }
            }
        } catch (e) { reportarErro("totem_morte:player", e); }
    }
}, 2);

// ==========================================
// 3. SISTEMA DE CONSUMO DA POÇÃO DO SUPERMAN
// ==========================================
world.afterEvents.itemCompleteUse.subscribe((event) => {
    const item = event.itemStack;
    const player = event.source;

    if (player.typeId === "minecraft:player" && item.typeId === "calca14:pocao_superman") {
        player.addEffect("minecraft:regeneration", 216000, { amplifier: 255 });
        player.addEffect("minecraft:absorption", 216000, { amplifier: 255 });
        player.addEffect("minecraft:resistance", 216000, { amplifier: 255 });
        player.addEffect("minecraft:fire_resistance", 216000, { amplifier: 255 });
        player.addEffect("minecraft:water_breathing", 216000, { amplifier: 255 });
        player.addEffect("minecraft:strength", 216000, { amplifier: 255 });
        player.addEffect("minecraft:haste", 216000, { amplifier: 255 });
        player.addEffect("minecraft:speed", 216000, { amplifier: 10 });
        player.addEffect("minecraft:jump_boost", 216000, { amplifier: 6 }); // Pulo ajustado para subir em casas com facilidade
        player.addEffect("minecraft:night_vision", 216000, { amplifier: 255 });

        // Queda lenta em nível 1 para planar com segurança
        player.addEffect("minecraft:slow_falling", 216000, { amplifier: 1, showParticles: false });
        player.addEffect("minecraft:saturation", 216000, { amplifier: 255 });

        player.addTag("superman_ativo");

        // Entrega os 2 itens de poder (só se o jogador ainda não tiver cada um).
        // Eles somem do inventário quando os poderes acabarem (ver vigilância).
        for (const idPoder of ITENS_SUPERMAN) darItemSuperman(player, idPoder);

        // Habilita voo se Education Edition estiver ativo
        player.runCommandAsync("ability @s mayfly true");

        player.sendMessage("§e§lVocê ganhou os poderes do Superman! Ao planar com a Élitro (Elytra), você tem propulsão infinita e voa como um foguete!");
        player.sendMessage("§b§l[Superman] §fVocê recebeu: Visão de Calor e Sopro Congelante. Segure cada item para usar o poder — eles somem quando os poderes acabarem!");
    }
});

// ==========================================
// 3B. PODERES DO SUPERMAN: VISÃO DE CALOR E SOPRO CONGELANTE
// ==========================================
// VISÃO DE CALOR — SEM projétil e SEM explosão. A ignição é um raycast
// direto, puro: parte dos olhos do jogador, segue a direção exata do
// olhar até 30 blocos e incendeia o primeiro alvo que atinge. Não há
// bola de fogo, não há explosão e nada depende da física de projétil —
// por isso funciona igual no chão, parado e VOANDO (Elytra/mayfly):
// o raycast é geometria (olhos + direção do olhar), não velocidade.
// Voando alto e mirando para baixo, o raycast desce até o chão/alvo
// lá embaixo e incendeia lá, sem parar no ar.
// TUDO que o olhar atinge pega fogo — qualquer entidade fica em chamas
// e o bloco atingido é incendiado. A fireball do ghast NÃO é summonable
// no Bedrock, por isso ela nunca é usada aqui.
// Cooldown da Visão de Calor automática (jogadorId -> tick do último disparo).
const cooldownCalor = new Map();

// Blocos que o raycast de calor atravessa sem parar (não são "alvo").
function calorAtravessa(tipo) {
    return tipo === "minecraft:air" ||
        tipo === "minecraft:water" ||
        tipo === "minecraft:flowing_water" ||
        tipo === "minecraft:light_block" ||
        tipo === "minecraft:snow_layer";
}

// Raycast de fogo: partículas de fogo ao longo da direção do olhar até
// 30 blocos. TUDO que estiver no caminho pega fogo de verdade: qualquer
// entidade (mob hostil, passivo ou outro jogador) fica em chamas por 8s
// com dano, e o bloco atingido é incendiado na face do impacto.
// Sem explosão: só chama + partículas de fogo.
function ataqueCalorRaycast(player) {
    try {
        const dim = player.dimension;
        const view = player.getViewDirection();
        const olho = { x: player.location.x, y: player.location.y + 1.6, z: player.location.z };
        let anterior = { x: olho.x, y: olho.y, z: olho.z };
        for (let d = 1; d <= 30; d++) {
            const p = { x: olho.x + view.x * d, y: olho.y + view.y * d, z: olho.z + view.z * d };
            try { dim.spawnParticle("minecraft:basic_flame_particle", p); } catch (e) {}
            // Entidade primeiro: um mob na frente de uma parede pega fogo
            // antes do raio parar na parede. QUALQUER entidade no caminho
            // pega fogo — não só mob hostil (nunca quem atirou).
            try {
                const alvos = dim.getEntities({ location: p, maxDistance: 1.5 });
                let atingiu = false;
                for (const alvo of alvos) {
                    if (!alvo.isValid() || alvo.id === player.id) continue;
                    if (alvo.typeId === "minecraft:item") continue;
                    try { alvo.setOnFire(8); } catch (e) {}
                    try { alvo.applyDamage(6, { cause: "fire" }); } catch (e) {}
                    atingiu = true;
                }
                if (atingiu) return;
            } catch (e) {}
            // Bloco sólido: incendeia a face atingida (a célula de ar de
            // onde o olhar veio) e o ar acima do bloco. Só acende onde
            // já há ar — nenhum bloco sólido é substituído.
            try {
                const bloco = dim.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
                if (bloco && !calorAtravessa(bloco.typeId)) {
                    acenderFogo(dim, anterior);
                    acenderFogo(dim, { x: Math.floor(p.x), y: Math.floor(p.y) + 1, z: Math.floor(p.z) });
                    return;
                }
            } catch (e) {}
            anterior = p;
        }
    } catch (e) { reportarErro("superman:calor_raycast", e); }
}

// Utilitário: acende fogo (bloco fire) numa célula de ar. Não substitui
// nenhum bloco sólido — só incendeia onde já há ar.
function acenderFogo(dim, pos) {
    try {
        const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
        const bloco = dim.getBlock({ x, y, z });
        if (!bloco || bloco.typeId !== "minecraft:air") return false;
        dim.runCommandAsync(`setblock ${x} ${y} ${z} fire`);
        return true;
    } catch (e) { return false; }
}

// Visão de Calor AUTOMÁTICA: incendeia sozinha por raycast assim que o
// jogador SEGURAR o item (não precisa clicar/usar). 1 disparo por
// segundo, só com poderes ativos. Funciona voando, no chão ou parado.
// Chamada pelo loop de vigilância (roda a cada 10 ticks).
function calorAutomatico(player) {
    const tick = system.currentTick;
    const ultimo = cooldownCalor.get(player.id) ?? -100;
    if (tick - ultimo < 20) return; // 20 ticks = 1s
    cooldownCalor.set(player.id, tick);
    try { player.runCommandAsync("playsound item.firecharge.use @s ~ ~ ~ 1 1"); } catch (e) {}
    ataqueCalorRaycast(player);
}

// Cobre uma coluna (x, z) com neve de tempestade. A superfície do chão é
// procurada descendo de yAncoragem (um ponto ACIMA do ponto mirado, em
// geral os olhos do jogador ou o ponto do olhar + 2) até 45 blocos
// abaixo — por isso funciona também voando alto e mirando para baixo:
// a varredura desce até o chão lá embaixo, onde o olhar está apontando,
// e a neve cai lá, não nos pés do jogador no ar. Se o topo for água
// superficial, congela em gelo; se for bloco sólido com ar acima, coloca
// uma camada de neve. Retorna true se fez algo. Nunca substitui bloco
// sólido, construção ou bloco de luz do domo — e nunca coloca neve na
// célula dos pés/cabeça do próprio jogador.
function cobrirChaoNevasca(dim, cx, cz, yAncoragem, player) {
    try {
        const px = Math.floor(player.location.x);
        const py = Math.floor(player.location.y);
        const pz = Math.floor(player.location.z);
        for (let y = yAncoragem; y >= yAncoragem - 45; y--) {
            const bloco = dim.getBlock({ x: cx, y, z: cz });
            if (!bloco) return false;
            if (bloco.typeId === "minecraft:air" || bloco.typeId === "minecraft:light_block") continue;
            if (bloco.typeId === "minecraft:snow_layer") return false; // já coberto
            if (bloco.typeId === "minecraft:water" || bloco.typeId === "minecraft:flowing_water") {
                dim.runCommandAsync(`setblock ${cx} ${y} ${cz} ice`);
                return true;
            }
            // Bloco sólido: a neve vai na célula acima dele, só se for ar.
            const acima = dim.getBlock({ x: cx, y: y + 1, z: cz });
            if (!acima || acima.typeId !== "minecraft:air") return false;
            // Nunca cobre os pés/cabeça do jogador.
            if (cx === px && cz === pz && (y + 1 === py || y + 1 === py + 1)) return false;
            dim.runCommandAsync(`setblock ${cx} ${y + 1} ${cz} snow_layer`);
            return true;
        }
    } catch (e) {}
    return false;
}

// Sopro Congelante CONTÍNUO — uma NEVASCA NA DIREÇÃO DO OLHAR: enquanto
// segurar o item, a cada 10 ticks espalha uma nuvem densa de flocos em
// cone PROJETADO A PARTIR DOS OLHOS ao longo da direção do olhar
// (alcance ~15 blocos, com a direção vertical do olhar incluída —
// mirando para baixo, o cone desce; mirando para cima, sobe), congela
// QUALQUER criatura no cone à frente (slowness por 100 ticks + dano) e
// deixa o chão SOB O CONE, lá onde o olhar aponta, coberto de neve como
// depois de uma tempestade — a neve persiste depois do sopro. Água
// superficial atingida pelo cone congela em gelo. Nada disso acontece
// nos pés do jogador: o cone e a neve começam a 2 blocos dos olhos e
// seguem o olhar.
// Chamada pelo loop de vigilância (roda a cada 10 ticks).
function soproCongelanteContinuo(player) {
    try {
        const dim = player.dimension;
        const view = player.getViewDirection();
        const olho = { x: player.location.x, y: player.location.y + 1.6, z: player.location.z };
        // Nevasca: 3 flocos por passo ao longo do olhar (com a componente
        // vertical do olhar), cone abrindo conforme se afasta. Até 15 blocos.
        for (let d = 1; d <= 15; d++) {
            const espalhar = 0.3 + d * 0.18;
            for (let i = 0; i < 3; i++) {
                const p = {
                    x: olho.x + view.x * d + (Math.random() - 0.5) * espalhar * 2,
                    y: olho.y + view.y * d + (Math.random() - 0.5) * espalhar,
                    z: olho.z + view.z * d + (Math.random() - 0.5) * espalhar * 2
                };
                try { dim.spawnParticle("minecraft:snowflake_particle", p); } catch (e) {}
            }
        }
        // Flocos caindo de cima sobre a área do cone — caem SOBRE o ponto
        // do olhar a cada distância, não sobre os pés do jogador.
        for (let i = 0; i < 10; i++) {
            const d = 2 + Math.random() * 12;
            const centro = { x: olho.x + view.x * d, y: olho.y + view.y * d, z: olho.z + view.z * d };
            const p = {
                x: centro.x + (Math.random() - 0.5) * 4,
                y: centro.y + 1 + Math.random() * 2,
                z: centro.z + (Math.random() - 0.5) * 4
            };
            try { dim.spawnParticle("minecraft:snowflake_particle", p); } catch (e) {}
        }
        // Neve no chão + água congelada: varre as colunas do cone, com o
        // centro de cada coluna calculado NO PONTO 3D DO OLHAR (olhos +
        // direção * distância, incluindo a altura). Máx. 12 colunas por
        // chamada (a cada 10 ticks) para não pesar — segurando o sopro
        // por alguns segundos, a tempestade cobre o chão à frente, onde
        // o jogador está mirando. A superfície é achada descendo do ponto
        // mirado, então voando alto e mirando para baixo a neve cobre o
        // chão lá embaixo, e nunca os pés do jogador no ar.
        let colocadas = 0;
        const colunas = new Set();
        for (let d = 2; d <= 15 && colocadas < 12; d += 2) {
            const centro = { x: olho.x + view.x * d, y: olho.y + view.y * d, z: olho.z + view.z * d };
            const yAncoragem = Math.floor(Math.max(olho.y, centro.y)) + 2;
            for (const [ox, oz] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
                if (colocadas >= 12) break;
                const cx = Math.floor(centro.x) + ox;
                const cz = Math.floor(centro.z) + oz;
                const chave = cx + "," + cz;
                if (colunas.has(chave)) continue;
                colunas.add(chave);
                if (cobrirChaoNevasca(dim, cx, cz, yAncoragem, player)) colocadas++;
            }
        }
        // Congela QUALQUER criatura no cone à frente (hostil ou passiva,
        // nunca jogadores): direção parecida com o olhar (produto escalar
        // > 0.7) e distância < 15 a partir do jogador.
        const mobs = dim.getEntities({ location: player.location, maxDistance: 15 });
        for (const mob of mobs) {
            if (!mob.isValid() || mob.id === player.id) continue;
            if (mob.typeId === "minecraft:player" || mob.typeId === "minecraft:item") continue;
            const dx = mob.location.x - player.location.x;
            const dy = (mob.location.y + 1) - (player.location.y + 1.6);
            const dz = mob.location.z - player.location.z;
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (dist < 1 || dist > 15) continue;
            const dot = (dx * view.x + dy * view.y + dz * view.z) / dist;
            if (dot < 0.7) continue;
            try { mob.addEffect("minecraft:slowness", 100, { amplifier: 2 }); } catch (e) {}
            try { mob.applyDamage(4, { cause: "magic" }); } catch (e) {}
            try { dim.spawnParticle("minecraft:snowflake_particle", { x: mob.location.x, y: mob.location.y + 1, z: mob.location.z }); } catch (e) {}
        }
        if (system.currentTick % 20 === 0) {
            try { player.runCommandAsync("playsound block.snow.break @s ~ ~ ~ 0.7 0.8"); } catch (e) {}
        }
    } catch (e) { reportarErro("superman:sopro_cone", e); }
}

// NOTA: os poderes de ataque NÃO usam mais itemUse (clique). Visão de Calor
// dispara sozinha ao segurar o item e o Sopro Congelante é um sopro contínuo
// ao segurar o item — ambos são acionados pelo loop de vigilância abaixo.

// REGENERAÇÃO DA ÉLITRO VOANDO COM OS PODERES DO SUPERMAN
// Enquanto o jogador tem a tag "superman_ativo" e está planando com a
// Elytra equipada, a Elytra recupera durabilidade aos poucos, para não
// quebrar no meio do voo. Só repara a Elytra do slot de peito (nunca
// Elytra no inventário nem outros itens) e só enquanto estiver planando
// (isGliding); no chão, mesmo com os poderes ativos, não repara.
// Ritmo: o loop de vigilância roda a cada 10 ticks (0,5s), e cada passada
// recupera 1 de durabilidade = +2/s. A Elytra gasta 1 de durabilidade
// por segundo de voo no vanilla, então voando com os poderes ela ainda
// recupera +1/s líquidos. O dano nunca fica abaixo de 0 (durabilidade
// nunca passa do máximo) e, quando os poderes acabam, a tag é removida
// e a reparação para — a Elytra volta a gastar normal.
// Detalhe da API: getEquipment devolve uma cópia do item, por isso o
// item modificado precisa ser devolvido com setEquipment para valer.
function regenerarElytraVoando(player) {
    try {
        const equipamento = player.getComponent("minecraft:equippable");
        if (!equipamento) return;
        const peito = equipamento.getEquipment(EquipmentSlot.Chest);
        if (!peito || peito.typeId !== "minecraft:elytra") return;
        const durabilidade = peito.getComponent("minecraft:durability");
        if (!durabilidade || durabilidade.damage <= 0) return;
        durabilidade.damage = Math.max(0, durabilidade.damage - 1);
        equipamento.setEquipment(EquipmentSlot.Chest, peito);
    } catch (e) { reportarErro("superman:elytra_regen", e); }
}

// ==========================================
// 4. VIGILÂNCIA DE PODERES, VOO CONTROLADO COM ÉLITRO E CONTADOR DO SUPERMAN
// ==========================================
// Mapa global: jogadorId → linha HUD do domo (atualizado pelo loop do domo)
const hudDomoLinhas = new Map();

system.runInterval(() => {
    const hudSuperLinhas = new Map();
    const superJogadores = world.getPlayers({ tags: ["superman_ativo"] });

    for (const p of superJogadores) {
        const temResistencia = p.getEffect("minecraft:resistance");

        // Se a poção acabar, limpa a tag e desliga o voo se não estiver no criativo
        if (!temResistencia) {
            p.removeTag("superman_ativo");
            p.runCommandAsync("ability @s mayfly false");
            // Os 2 itens de poder somem junto com os poderes.
            for (const idPoder of ITENS_SUPERMAN) {
                p.runCommandAsync(`clear @s ${idPoder}`);
            }
            p.sendMessage("§c§lSeus poderes se esgotaram!");
            p.sendMessage("§c§l[Superman] §fA Visão de Calor e o Sopro Congelante sumiram junto com os poderes.");
            continue;
        }

        // VOO DO SUPERMAN COM ÉLITRO (Controlado e Suave)
        try {
            if (p.isGliding) {
                const vel = p.getVelocity();
                const velAtual = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z);
                const view = p.getViewDirection();

                // 1. Limite de Altitude (teto seguro em Y=320 para não sumir no espaço)
                if (p.location.y > 320 && view.y > 0) {
                    // Impede subir além de Y=320, forçando voo horizontal
                    view.y = 0;
                }

                // 2. Velocidade controlada: só acelera se a velocidade estiver abaixo do limite (1.76, +30%)
                // Isso evita que o impulso acumule e dispare sem controle
                if (velAtual < 1.76) {
                    const forca = Math.max(0.104, 0.364 * (1 - (velAtual / 1.76)));
                    p.applyImpulse({
                        x: view.x * forca,
                        y: view.y * forca,
                        z: view.z * forca
                    });
                }

                // Efeito sonoro discreto e partículas suaves apenas a cada 10 ticks (0.5s)
                if (system.currentTick % 10 === 0) {
                    p.runCommandAsync("particle minecraft:sonic_explosion ~ ~ ~");
                    p.runCommandAsync("playsound firework.blast @s ~ ~ ~ 0.2 1.3");
                }

                // 3. Regeneração da Elytra: planando com os poderes do
                // Superman, a Elytra equipada recupera 1 de durabilidade
                // por passada do loop (0,5s) = +2/s, mais que o desgaste
                // do voo — ela não quebra enquanto os poderes durarem.
                regenerarElytraVoando(p);
            }
        } catch (e) { reportarErro("superman:elytra_fly", e); }

        // ── Visão de Calor AUTOMÁTICA e Sopro Congelante CONTÍNUO ──
        // Disparam sozinhos ao SEGURAR o item (sem clicar), só com poderes ativos.
        if (temItemEquipado(p, ITEM_CALOR)) calorAutomatico(p);
        if (temItemEquipado(p, ITEM_GELO)) soproCongelanteContinuo(p);

        // ── HUD unificado: Superman + Domo + Mapa dos Domos (evita conflito de setActionBar) ──
        const ticksRestantes = temResistencia.duration;
        const totalSegundos = Math.ceil(ticksRestantes / 20);
        const horas = Math.floor(totalSegundos / 3600);
        const minutos = Math.floor((totalSegundos % 3600) / 60);
        const segundos = totalSegundos % 60;
        const tempoStr = horas > 0
            ? `${horas}h ${minutos}m ${segundos}s`
            : minutos > 0
                ? `${minutos}m ${segundos}s`
                : `${segundos}s`;

        hudSuperLinhas.set(p.id, `§b§l🛡 Superman §r§7| §fPoderes: §a${tempoStr}`);
    }

    for (const p of world.getPlayers()) {
        if (!p.isValid()) continue;
        const partes = [];

        const linhaDomo = hudDomoLinhas.get(p.id);
        if (linhaDomo) partes.push(`§b§l🛡 ${linhaDomo}`);

        const linhaSuper = hudSuperLinhas.get(p.id);
        if (linhaSuper) partes.push(linhaSuper);

        if (temItemEquipado(p, "calca14:mapa_domos")) {
            const px = Math.floor(p.location.x);
            const py = Math.floor(p.location.y);
            const pz = Math.floor(p.location.z);
            let olhar = "";
            try {
                const view = p.getViewDirection();
                olhar = ` §7(${direcaoCardeal(view.x, view.z)})`;
            } catch (e) {}

            const prox = encontrarDomoMaisProximo(p);
            const infoDomo = prox
                ? `§f${prox.dist}b §e${prox.dir} §7(${prox.domo.x}, ${prox.domo.y}, ${prox.domo.z})`
                : (domosProtecao.size > 0 ? "§7outra dim." : "§7nenhum");

            partes.push(`§eMapa §r§fXYZ: §a${px}, ${py}, ${pz}${olhar} §8| §bDomo: ${infoDomo}`);
        }

        if (partes.length > 0) {
            p.onScreenDisplay.setActionBar(partes.join(" §r§8| "));
        }
    }
}, 10);

// ==========================================
// 5. SISTEMA DE ÂNCORA E AMULETO DE RETORNO (Múltiplas Âncoras)
// ==========================================
const PROP_ANCORAS_LISTA = "ancoras_retorno_lista";
const PROP_ANCORA_LEGADA = "ancora_retorno_pos";

function carregarAncorasJogador(player) {
    let lista = [];
    try {
        const raw = player.getDynamicProperty(PROP_ANCORAS_LISTA);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) lista = parsed;
        }
    } catch (e) {
        reportarErro("ancora:carregar", e);
    }

    // Migração automática do formato antigo (âncora única)
    try {
        const legadoRaw = player.getDynamicProperty(PROP_ANCORA_LEGADA);
        if (legadoRaw) {
            const legado = JSON.parse(legadoRaw);
            if (legado && typeof legado.x === "number" && legado.dim) {
                const bx = Math.floor(legado.x);
                const by = Math.floor(legado.y) - 1;
                const bz = Math.floor(legado.z);
                const jaExiste = lista.some(
                    (a) => a.dim === legado.dim && a.bx === bx && a.by === by && a.bz === bz
                );
                if (!jaExiste) {
                    lista.push({
                        nome: proximoNomeAncora(lista),
                        x: legado.x,
                        y: legado.y,
                        z: legado.z,
                        bx,
                        by,
                        bz,
                        dim: legado.dim
                    });
                    salvarAncorasJogador(player, lista);
                }
            }
            player.setDynamicProperty(PROP_ANCORA_LEGADA, undefined);
        }
    } catch (e) {
        reportarErro("ancora:migrar", e);
    }

    return lista;
}

function salvarAncorasJogador(player, ancoras) {
    try {
        player.setDynamicProperty(PROP_ANCORAS_LISTA, JSON.stringify(ancoras));
    } catch (e) {
        reportarErro("ancora:salvar", e);
    }
}

function proximoNomeAncora(ancoras) {
    const usados = new Set(ancoras.map((a) => a.nome));
    let n = 1;
    while (usados.has(`Âncora ${n}`)) n++;
    return `Âncora ${n}`;
}

function teleportarParaAncora(player, ancora) {
    try {
        const targetDim = world.getDimension(ancora.dim);
        player.runCommandAsync("playsound mob.endermen.portal @s ~ ~ ~ 1 1");
        player.teleport(
            { x: ancora.x, y: ancora.y, z: ancora.z },
            { dimension: targetDim }
        );
        player.sendMessage(`§b§l[Âncora] §aTeleportado para "${ancora.nome}"!`);
        targetDim.spawnParticle("minecraft:portal_reverse_particle", { x: ancora.x, y: ancora.y, z: ancora.z });
    } catch (e) {
        reportarErro("amuleto_retorno", e);
    }
}

function abrirMenuRenomearAncora(player) {
    const ancoras = carregarAncorasJogador(player);
    if (ancoras.length === 0) return;

    const opcoes = ancoras.map((a) => `${a.nome} (${nomeDimensao(a.dim)}: ${a.bx}, ${a.by}, ${a.bz})`);
    const modal = new ModalFormData()
        .title("Renomear Âncora")
        .dropdown("Escolha a âncora:", opcoes, 0)
        .textField("Novo nome:", "Ex: Casa, Mina, Portal...", "");

    modal.show(player).then((res) => {
        if (res.canceled) return;
        const [idx, novoNomeRaw] = res.formValues;
        const novoNome = String(novoNomeRaw || "").trim().slice(0, 32);
        if (!novoNome) {
            player.sendMessage("§c§l[Âncora] §fInforme um nome válido.");
            return;
        }
        const atualizadas = carregarAncorasJogador(player);
        if (!atualizadas[idx]) return;
        const nomeAntigo = atualizadas[idx].nome;
        atualizadas[idx].nome = novoNome;
        salvarAncorasJogador(player, atualizadas);
        player.sendMessage(`§b§l[Âncora] §f"${nomeAntigo}" renomeada para "${novoNome}".`);
    }).catch((e) => reportarErro("ancora:renomear", e));
}

function abrirMenuRemoverAncora(player) {
    const ancoras = carregarAncorasJogador(player);
    if (ancoras.length === 0) return;

    const form = new ActionFormData()
        .title("Remover Âncora")
        .body("Selecione uma âncora para remover da sua lista:");

    for (const a of ancoras) {
        form.button(`§c${a.nome}\n§8${nomeDimensao(a.dim)} (${a.bx}, ${a.by}, ${a.bz})`);
    }

    form.show(player).then((res) => {
        if (res.canceled) return;
        const atualizadas = carregarAncorasJogador(player);
        const removida = atualizadas.splice(res.selection, 1)[0];
        if (!removida) return;
        salvarAncorasJogador(player, atualizadas);
        player.sendMessage(`§e§l[Âncora] §f"${removida.nome}" removida da lista.`);
    }).catch((e) => reportarErro("ancora:remover_menu", e));
}

function abrirMenuAncoras(player) {
    const ancoras = carregarAncorasJogador(player);
    if (ancoras.length === 0) return;

    const form = new ActionFormData()
        .title("Amuleto de Retorno")
        .body("Escolha uma âncora para teleportar:\n§7(Dica: agache ao usar com 1 âncora para abrir este menu)");

    for (const a of ancoras) {
        const distTxt = formatarDistanciaTexto(player, { x: a.x, y: a.y, z: a.z }, a.dim);
        form.button(`§b${a.nome}\n§8${nomeDimensao(a.dim)} (${a.bx}, ${a.by}, ${a.bz}) • ${distTxt}`, "textures/items/ender_eye");
    }

    form.button("§eRenomear âncora");
    form.button("§cRemover âncora da lista");

    form.show(player).then((res) => {
        if (res.canceled) return;
        const idx = res.selection;
        const atuais = carregarAncorasJogador(player);
        if (idx < atuais.length) {
            teleportarParaAncora(player, atuais[idx]);
        } else if (idx === atuais.length) {
            abrirMenuRenomearAncora(player);
        } else if (idx === atuais.length + 1) {
            abrirMenuRemoverAncora(player);
        }
    }).catch((e) => reportarErro("ancora:menu", e));
}

// Salva a nova âncora na lista do jogador ao colocar o bloco
world.afterEvents.playerPlaceBlock.subscribe((event) => {
    const { player, block } = event;
    if (block.typeId !== "calca14:ancora_retorno") return;

    const bx = Math.floor(block.location.x);
    const by = Math.floor(block.location.y);
    const bz = Math.floor(block.location.z);
    const dim = block.dimension.id;

    const ancoras = carregarAncorasJogador(player);
    const existente = ancoras.find((a) => a.dim === dim && a.bx === bx && a.by === by && a.bz === bz);
    if (!existente) {
        const nome = proximoNomeAncora(ancoras);
        ancoras.push({
            nome,
            x: bx + 0.5,
            y: by + 1.0,
            z: bz + 0.5,
            bx,
            by,
            bz,
            dim
        });
        salvarAncorasJogador(player, ancoras);
        player.sendMessage(`§b§l[Âncora] §f"${nome}" salva em (${bx}, ${by}, ${bz})! (${ancoras.length} ativa(s))`);
    } else {
        player.sendMessage(`§b§l[Âncora] §f"${existente.nome}" confirmada em (${bx}, ${by}, ${bz})!`);
    }
    player.runCommandAsync("playsound block.respawn_anchor.charge @s ~ ~ ~ 1 1.2");
});

// Remove a âncora da lista dos jogadores online quando o bloco é quebrado
world.afterEvents.playerBreakBlock.subscribe((event) => {
    const { block, brokenBlockPermutation } = event;
    const typeId = brokenBlockPermutation ? brokenBlockPermutation.type.id : block.typeId;
    if (typeId !== "calca14:ancora_retorno") return;

    const bx = Math.floor(block.location.x);
    const by = Math.floor(block.location.y);
    const bz = Math.floor(block.location.z);
    const dim = block.dimension.id;

    for (const p of world.getPlayers()) {
        const ancoras = carregarAncorasJogador(p);
        const removidas = ancoras.filter((a) => a.dim === dim && a.bx === bx && a.by === by && a.bz === bz);
        if (removidas.length === 0) continue;

        const restantes = ancoras.filter((a) => !(a.dim === dim && a.bx === bx && a.by === by && a.bz === bz));
        salvarAncorasJogador(p, restantes);
        for (const r of removidas) {
            p.sendMessage(`§e§l[Âncora] §f"${r.nome}" em (${bx}, ${by}, ${bz}) foi removida.`);
        }
    }
});

// Teleporta ou abre menu de seleção ao usar o Amuleto de Retorno
world.afterEvents.itemUse.subscribe((event) => {
    const { source: player, itemStack } = event;
    if (player.typeId !== "minecraft:player") return;
    if (itemStack.typeId !== "calca14:amuleto_retorno") return;

    const ancoras = carregarAncorasJogador(player);
    if (ancoras.length === 0) {
        player.sendMessage("§c§l[Âncora] §fVocê ainda não colocou nenhuma Âncora de Retorno no mundo!");
        return;
    }

    // Com 1 âncora e sem agachar, teleporta direto; com 2+ ou agachado, abre o menu
    if (ancoras.length === 1 && !player.isSneaking) {
        teleportarParaAncora(player, ancoras[0]);
        return;
    }

    abrirMenuAncoras(player);
});

// Recalcula o HUD de cada jogador considerando TODOS os domos registrados
// (usa o domo mais próximo, para funcionar quando há domos vizinhos)
function atualizarHudDomos() {
    hudDomoLinhas.clear();
    for (const p of world.getPlayers()) {
        let menorDist = Infinity;
        for (const [, domo] of domosProtecao) {
            if (p.dimension.id !== domo.dim) continue;
            const dx = p.location.x - (domo.x + 0.5);
            const dy = p.location.y - (domo.y + 0.5);
            const dz = p.location.z - (domo.z + 0.5);
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (dist <= 64 && dist < menorDist) menorDist = dist;
        }
        if (menorDist !== Infinity) {
            hudDomoLinhas.set(p.id, `Domo Ativo §r§7| §fBorda: §a${Math.floor(64 - menorDist)} blocos`);
        }
    }
}

// ==========================================
// 6. DOMO DA PROTEÇÃO (Raio 64 blocos)
// ==========================================
// Lista de posições de domos ativos registrados
const domosProtecao = new Map(); // chave: "dim:x,y,z", valor: { dim, x, y, z }

function getChaveDomo(dim, x, y, z) {
    return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

// Persiste a lista de domos no world dynamic property
function salvarDomosPersistidos() {
    try {
        const lista = [];
        for (const [, domo] of domosProtecao) {
            lista.push(domo);
        }
        world.setDynamicProperty("domos_persistidos", JSON.stringify(lista));
    } catch (e) { reportarErro("salvar_domos", e); }
}

// Carrega domos persistidos ao iniciar o script (após reload de mundo)
system.run(() => {
    try {
        const raw = world.getDynamicProperty("domos_persistidos");
        if (raw) {
            const lista = JSON.parse(raw);
            for (const domo of lista) {
                const chave = getChaveDomo(domo.dim, domo.x, domo.y, domo.z);
                domosProtecao.set(chave, domo);
                // SEMPRE re-verifica ao carregar o mundo: a versão antiga
                // registrava luzes como colocadas mesmo quando o comando
                // falhava, então "luzes" não vazio NÃO prova que há luz no
                // mundo. Zera o registro e reagenda a grade inteira — a
                // colocação encontra as luzes que já existem e só as
                // registra de novo, sem duplicar.
                domo.luzes = [];
                agendarLuzesDomo(chave, domo);
            }
        }
    } catch (e) { reportarErro("carregar_domos", e); }
});

// ==========================================
// 6A. ILUMINAÇÃO DO DOMO COM BLOCOS DE LUZ INVISÍVEIS
// ==========================================
// A área do domo (raio 64) fica iluminada no escuro como se fosse dia:
// blocos minecraft:light_block nível 15, invisíveis, numa grade espaçada
// de 6 blocos. Um bloco de luz nível 15 ilumina ~15 blocos ao redor,
// então a grade de 6 blocos cobre toda a área com folga.
// - Os blocos de luz ficam SEMPRE enquanto o domo existir (de dia eles
//   são invisíveis e não mudam nada; à noite iluminam a área). Não há
//   liga/desliga por horário para não complicar com reload de mundo.
// - Só é colocado onde já há AR, nunca substitui bloco sólido, planta,
//   tocha ou construção do jogador.
// - Altura: em cada coluna procura o CHÃO descendo do TOPO da esfera do
//   domo até a base dela, então a luz fica rente ao chão real onde o
//   jogador anda, qualquer que seja a altura dele — vale profundo,
//   encosta íngreme ou montanha alta. (O bug anterior procurava o chão
//   só de domo.y-12 até domo.y+6: colunas de montanha acima disso eram
//   puladas e ficavam escuras à noite, principalmente com o bloco do
//   domo no pé da montanha.)
// - Grade adensada de 6 para 4 blocos: em terreno íngreme o relevo
//   bloqueia a luz, então colunas mais próximas cobrem cada terraço
//   da encosta; a colocação continua em lotes de 25 por passada.
// - As posições ficam salvas em domo.luzes (persistidas junto com os
//   domos) para a limpeza completa quando o domo for removido — e só são
//   registradas DEPOIS de confirmar que a luz está no mundo (o bug da
//   versão antiga: o comando falhava e a luz era registrada mesmo assim).
// - Sem lag: a colocação/remoção é feita em lotes de 25 por passada do
//   loop do domo (que roda a cada 2 ticks), nunca o domo inteiro de uma vez.
// - Colocação pela API (colocarLuzInvisivel), nunca pelo comando
//   "light[block_light_level=15]" — ver o comentário do utilitário.
// - Auto-reparo: ao carregar o mundo os domos são re-iluminados, e o loop
//   do domo reagenda a grade se um domo ficar sem nenhuma luz registrada.
const PASSO_GRADE_LUZ = 4;      // espaçamento da grade (blocos) — adensado de 6 para 4
const RAIO_GRADE_LUZ = 60;      // grade cobre até 60 blocos do centro (raio do domo: 64)
const RAIO_DOMO_LUZ = 64;       // raio da esfera do domo: a busca do chão vai do topo à base da esfera
const LOTE_LUZ_POR_PASSADA = 25;

// Filas de trabalho (processadas em lotes pelo loop do domo).
// Colocar: { dim, x, z, domoChave, tentativas } — o Y é resolvido na hora (primeiro ar).
// Remover: { dim, x, y, z, tentativas }
const filaLuzesColocar = [];
const filaLuzesRemover = [];

// Gera as colunas (x, z) da grade dentro do raio da luz do domo.
function colunasGradeLuzDomo(domo) {
    const colunas = [];
    for (let dx = -RAIO_GRADE_LUZ; dx <= RAIO_GRADE_LUZ; dx += PASSO_GRADE_LUZ) {
        for (let dz = -RAIO_GRADE_LUZ; dz <= RAIO_GRADE_LUZ; dz += PASSO_GRADE_LUZ) {
            if (dx * dx + dz * dz > RAIO_GRADE_LUZ * RAIO_GRADE_LUZ) continue;
            colunas.push({ x: domo.x + dx, z: domo.z + dz });
        }
    }
    return colunas;
}

// Encontra onde a luz deve ficar numa coluna: a SUPERFÍCIE MAIS ALTA
// dentro da esfera do domo, descendo do topo da esfera até a base dela.
// Assim a luz fica rente ao chão real onde o jogador anda, qualquer que
// seja a altura dele — vale profundo, encosta íngreme ou montanha cujo
// topo está bem acima do bloco do domo (o bug anterior: a busca só ia
// de domo.y-12 até domo.y+6, então colunas de montanha alta eram
// puladas e ficavam escuras à noite).
// Retorna { alvoY, jaExiste } ou { chunkDescarregado: true } ou null
// (coluna toda sólida dentro da esfera — sem ar onde pôr a luz).
function encontrarChaoLuz(dim, domo, x, z) {
    const dx = x - domo.x;
    const dz = z - domo.z;
    const distHorizSq = dx * dx + dz * dz;
    if (distHorizSq > RAIO_DOMO_LUZ * RAIO_DOMO_LUZ) return null;
    // Meia-altura da esfera do domo nesta coluna: o topo e a base da
    // esfera variam com a distância horizontal ao centro.
    const meiaAltura = Math.floor(Math.sqrt(Math.max(0, RAIO_DOMO_LUZ * RAIO_DOMO_LUZ - distHorizSq)));
    const yTopo = Math.min(domo.y + meiaAltura, 320);
    const yBase = Math.max(domo.y - meiaAltura, -60);
    // Desce do topo da esfera: o primeiro ar sobre chão sólido é a
    // superfície mais alta da coluna. Usa 1 getBlock por altura,
    // guardando o bloco da altura anterior (blocoAcima).
    let blocoAcima = null; // bloco em y+1 (null na primeira iteração)
    for (let y = yTopo; y >= yBase; y--) {
        const bloco = dim.getBlock({ x, y, z });
        if (!bloco) return { chunkDescarregado: true };
        if (bloco.typeId === "minecraft:light_block") {
            // Luz já colocada aqui (reload de mundo): só registra de novo.
            return { alvoY: y, jaExiste: true };
        }
        if (blocoAcima) {
            const acimaEhAr = blocoAcima.typeId === "minecraft:air" ||
                blocoAcima.typeId === "minecraft:light_block";
            if (acimaEhAr && bloco.typeId !== "minecraft:air" &&
                bloco.typeId !== "minecraft:light_block") {
                // Ar sobre chão sólido (terra, pedra, neve, folhas etc.):
                // a luz fica nesse ar, rente ao chão.
                return { alvoY: y + 1, jaExiste: blocoAcima.typeId === "minecraft:light_block" };
            }
        }
        blocoAcima = bloco;
    }
    // Coluna toda sólida dentro da esfera (dentro de um morro): sem ar
    // onde pôr a luz — pula; as colunas vizinhas (grade de 4) cobrem.
    return null;
}

// Agenda a iluminação de um domo recém-criado (colocação em lotes).
function agendarLuzesDomo(chave, domo) {
    if (!domo.luzes) domo.luzes = [];
    for (const col of colunasGradeLuzDomo(domo)) {
        filaLuzesColocar.push({ dim: domo.dim, x: col.x, z: col.z, domoChave: chave, tentativas: 0 });
    }
}

// Agenda a remoção de todas as luzes de um domo (limpeza em lotes).
// Só remove blocos que ainda são light_block — se o jogador construiu
// algo no lugar da luz, a construção é preservada.
function agendarRemocaoLuzesDomo(domo) {
    if (!domo.luzes) return;
    for (const pos of domo.luzes) {
        filaLuzesRemover.push({ dim: domo.dim, x: pos.x, y: pos.y, z: pos.z, tentativas: 0 });
    }
    domo.luzes = [];
}

// Processa um lote das filas de luz. Chamado pelo loop do domo.
function processarFilasLuzDomo() {
    // ── Colocar luzes ──
    let colocouAlguma = false;
    for (let i = 0; i < LOTE_LUZ_POR_PASSADA && filaLuzesColocar.length > 0; i++) {
        const item = filaLuzesColocar.shift();
        const domo = domosProtecao.get(item.domoChave);
        if (!domo) continue; // domo removido antes de a luz ser colocada
        try {
            const dim = world.getDimension(item.dim);
            // Encontra o chão da coluna e onde a luz deve ficar (rente ao chão).
            const achado = encontrarChaoLuz(dim, domo, item.x, item.z);
            if (!achado) continue; // sem chão na faixa: pula, as vizinhas cobrem
            if (achado.chunkDescarregado) {
                // Chunk ainda descarregado (borda do domo longe do jogador):
                // tenta de novo depois, com limite de tentativas.
                item.tentativas = (item.tentativas || 0) + 1;
                if (item.tentativas < 1800) filaLuzesColocar.push(item);
                continue;
            }
            const alvoY = achado.alvoY;
            // Só registra a luz DEPOIS de confirmar que ela está no mundo.
            // (A versão antiga registrava sem conferir, e o comando falhava.)
            const ok = achado.jaExiste || colocarLuzInvisivel(dim, item.x, alvoY, item.z);
            if (!ok) {
                item.tentativas = (item.tentativas || 0) + 1;
                if (item.tentativas < 20) filaLuzesColocar.push(item);
                continue;
            }
            if (!domo.luzes) domo.luzes = [];
            if (!domo.luzes.some((p) => p.x === item.x && p.y === alvoY && p.z === item.z)) {
                domo.luzes.push({ x: item.x, y: alvoY, z: item.z });
            }
            colocouAlguma = true;
        } catch (e) { reportarErro("domo:luz_colocar", e); }
    }
    // Salva a lista de luzes colocadas (para a limpeza após reload de mundo).
    if (colocouAlguma) salvarDomosPersistidos();

    // ── Remover luzes ──
    for (let i = 0; i < LOTE_LUZ_POR_PASSADA && filaLuzesRemover.length > 0; i++) {
        const item = filaLuzesRemover.shift();
        try {
            const dim = world.getDimension(item.dim);
            const bloco = dim.getBlock({ x: item.x, y: item.y, z: item.z });
            if (!bloco) {
                // Chunk descarregado: tenta de novo depois (limite de tentativas).
                item.tentativas++;
                if (item.tentativas < 1800) filaLuzesRemover.push(item);
                continue;
            }
            // Só apaga se ainda for bloco de luz (preserva construção do jogador).
            if (bloco.typeId === "minecraft:light_block") {
                removerLuzInvisivel(dim, item.x, item.y, item.z);
            }
        } catch (e) { reportarErro("domo:luz_remover", e); }
    }
}

world.afterEvents.playerPlaceBlock.subscribe((event) => {
    const { block } = event;
    if (block.typeId === "calca14:domo_protecao") {
        const chave = getChaveDomo(block.dimension.id, block.location.x, block.location.y, block.location.z);
        const novoDomo = {
            dim: block.dimension.id,
            x: Math.floor(block.location.x),
            y: Math.floor(block.location.y),
            z: Math.floor(block.location.z),
            luzes: []
        };
        domosProtecao.set(chave, novoDomo);
        salvarDomosPersistidos();
        agendarLuzesDomo(chave, novoDomo);
        block.dimension.runCommandAsync(`playsound beacon.activate @a ${block.location.x} ${block.location.y} ${block.location.z} 1 1`);
        block.dimension.spawnParticle("minecraft:totem_particle", { x: block.location.x + 0.5, y: block.location.y + 1, z: block.location.z + 0.5 });
        for (const p of world.getPlayers()) {
            p.sendMessage(`§b§l[Domo] §fDomo da Proteção ativado em (${Math.floor(block.location.x)}, ${Math.floor(block.location.y)}, ${Math.floor(block.location.z)})!`);
        }
    }
});

world.afterEvents.playerBreakBlock.subscribe((event) => {
    const { block } = event;
    if (block.typeId === "calca14:domo_protecao") {
        const chave = getChaveDomo(block.dimension.id, block.location.x, block.location.y, block.location.z);
        const domoRemovido = domosProtecao.get(chave);
        if (domoRemovido) agendarRemocaoLuzesDomo(domoRemovido);
        domosProtecao.delete(chave);
        salvarDomosPersistidos();
        block.dimension.runCommandAsync(`playsound beacon.deactivate @a ${block.location.x} ${block.location.y} ${block.location.z} 1 1`);
    }
});

// Evento imediato de spawn: se qualquer entidade nascer dentro de 64 blocos de um domo, morre na mesma hora
world.afterEvents.entitySpawn.subscribe((event) => {
    const entity = event.entity;
    if (!entity || !entity.isValid() || entity.typeId === "minecraft:player") return;

    for (const [chave, domo] of domosProtecao) {
        if (entity.dimension.id !== domo.dim) continue;
        const dx = entity.location.x - (domo.x + 0.5);
        const dy = entity.location.y - (domo.y + 0.5);
        const dz = entity.location.z - (domo.z + 0.5);
        const distSq = dx * dx + dy * dy + dz * dz;

        if (distSq <= 64 * 64) {
            // Verifica se é monstro
            const typeFamily = entity.getComponent("minecraft:type_family");
            const isMonster = (typeFamily && typeFamily.hasTypeFamily("monster")) || entity.matches({ families: ["monster"] });
            if (isMonster) {
                try {
                    const mobPos = entity.location;
                    entity.kill();
                    entity.dimension.spawnParticle("minecraft:huge_explosion_emitter", mobPos);
                    entity.dimension.spawnParticle("minecraft:electric_spark_particle", mobPos);
                } catch (e) { reportarErro("entity_spawn:domo", e); }
            }
        }
    }
});

// Loop de proteção do domo: a cada 2 ticks elimina continuamente TODOS os monstros dentro do raio de 64 blocos
let contadorDomo = 0; // contador próprio: o loop do domo roda a cada 2 ticks
system.runInterval(() => {
    contadorDomo++;
    for (const [chave, domo] of domosProtecao) {
        try {
            const dim = world.getDimension(domo.dim);
            const centro = { x: domo.x + 0.5, y: domo.y + 0.5, z: domo.z + 0.5 };

            // Confirma se o bloco ainda existe no local
            const blocoAtual = dim.getBlock({ x: domo.x, y: domo.y, z: domo.z });

            // Chunk descarregado (jogador longe): não apaga o domo, só espera o chunk voltar
            if (!blocoAtual) continue;

            // Bloco realmente não existe mais no local
            if (blocoAtual.typeId !== "calca14:domo_protecao") {
                agendarRemocaoLuzesDomo(domo);
                domosProtecao.delete(chave);
                salvarDomosPersistidos();
                continue;
            }

            // Auto-reparo da iluminação: se o domo ficou sem nenhuma luz
            // registrada (ex.: fila descartada ou registro fantasma da
            // versão antiga), reagenda a grade inteira.
            if (contadorDomo % 600 === 0 && (!domo.luzes || domo.luzes.length === 0) &&
                !filaLuzesColocar.some((it) => it.domoChave === chave)) {
                agendarLuzesDomo(chave, domo);
            }

            // Partícula periódica no topo do bloco do domo e aura azulada
            if (contadorDomo % 10 === 0) {
                dim.spawnParticle("minecraft:endrod", { x: centro.x, y: centro.y + 0.6, z: centro.z });
            }

            // Exibe o limite do domo azulado em pontos rotativos (anel de 64 blocos com faíscas azuis elétricas)
            if (contadorDomo % 5 === 0) {
                const raio = 64;
                const baseAngulo = (system.currentTick * 0.05) % (Math.PI * 2);
                for (let i = 0; i < 12; i++) {
                    const angulo = baseAngulo + (i * Math.PI / 6);
                    const px = centro.x + Math.cos(angulo) * raio;
                    const pz = centro.z + Math.sin(angulo) * raio;
                    dim.spawnParticle("minecraft:electric_spark_particle", { x: px, y: centro.y + 1, z: pz });
                    dim.spawnParticle("minecraft:blue_flame_particle", { x: px, y: centro.y + 2, z: pz });
                }
            }

            // ── Indicativo visual para o jogador dentro do domo ──────────────────
            // Verifica quais jogadores estão dentro do raio e mostra HUD + partículas
            const jogadoresDentro = dim.getEntities({
                location: centro,
                maxDistance: 64,
                type: "minecraft:player"
            });


            for (const p of jogadoresDentro) {
                if (!p.isValid()) continue;

                // Calcula distância do jogador ao centro do domo
                const dx = p.location.x - centro.x;
                const dy = p.location.y - centro.y;
                const dz = p.location.z - centro.z;
                const dist = Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz));
                const distFronteira = 64 - dist;


                // Partículas de aura azul ao redor do jogador a cada 1 segundo
                if (contadorDomo % 10 === 0) {
                    p.runCommandAsync("particle minecraft:blue_flame_particle ~ ~1 ~");
                    p.runCommandAsync("particle minecraft:endrod ~ ~0.5 ~");
                }
            }


            // Procura e elimina todos os monstros em duas camadas:
            // - Raio interno (64 blocos): eliminação imediata e silenciosa
            // - Raio externo/buffer (70 blocos): elimina antes de chegarem à borda
            //   protegendo Villagers, players e qualquer entidade amigável dentro do domo
            const monstros = dim.getEntities({
                location: centro,
                maxDistance: 70,  // 6 blocos a mais de margem para eliminar antes de cruzar a fronteira
                families: ["monster"]
            });

            for (const mob of monstros) {
                try {
                    if (!mob.isValid() || mob.typeId === "minecraft:player") continue;
                    const mobPos = mob.location;
                    mob.kill();

                    // Efeito de desintegração sagrada apenas para mobs dentro dos 64 blocos
                    const dxM = mobPos.x - centro.x;
                    const dyM = mobPos.y - centro.y;
                    const dzM = mobPos.z - centro.z;
                    const distMob = Math.sqrt(dxM*dxM + dyM*dyM + dzM*dzM);
                    if (distMob <= 64) {
                        dim.spawnParticle("minecraft:huge_explosion_emitter", mobPos);
                        dim.spawnParticle("minecraft:electric_spark_particle", mobPos);
                        dim.runCommandAsync(`playsound random.orb @a ${mobPos.x} ${mobPos.y} ${mobPos.z} 1 1.5`);
                    }
                } catch (e) {
                    reportarErro("domo:killMob", e);
                }
            }
        } catch (e) {
            reportarErro("domo:loop", e);
        }
    }
    processarFilasLuzDomo();
    atualizarHudDomos();
}, 2);

// ==========================================
// TABELA DE MINÉRIOS (quantidade base, sem Fortuna)
// min/max = quantidade aleatória dropada por bloco
// ==========================================
const MINERIOS = {
    "minecraft:coal_ore":              { item: "minecraft:coal",           min: 1, max: 1 },
    "minecraft:deepslate_coal_ore":    { item: "minecraft:coal",           min: 1, max: 1 },
    "minecraft:diamond_ore":           { item: "minecraft:diamond",        min: 1, max: 1 },
    "minecraft:deepslate_diamond_ore": { item: "minecraft:diamond",        min: 1, max: 1 },
    "minecraft:emerald_ore":           { item: "minecraft:emerald",        min: 1, max: 1 },
    "minecraft:deepslate_emerald_ore": { item: "minecraft:emerald",        min: 1, max: 1 },
    "minecraft:lapis_ore":             { item: "minecraft:lapis_lazuli",   min: 4, max: 9 },
    "minecraft:deepslate_lapis_ore":   { item: "minecraft:lapis_lazuli",   min: 4, max: 9 },
    "minecraft:redstone_ore":          { item: "minecraft:redstone",       min: 4, max: 5 },
    "minecraft:deepslate_redstone_ore":{ item: "minecraft:redstone",       min: 4, max: 5 },
    "minecraft:nether_quartz_ore":     { item: "minecraft:quartz",         min: 1, max: 1 },
    "minecraft:nether_gold_ore":       { item: "minecraft:gold_nugget",    min: 2, max: 6 },
    "minecraft:copper_ore":            { item: "minecraft:raw_copper",     min: 2, max: 5 },
    "minecraft:deepslate_copper_ore":  { item: "minecraft:raw_copper",     min: 2, max: 5 },
    "minecraft:gold_ore":              { item: "minecraft:raw_gold",       min: 1, max: 1 },
    "minecraft:deepslate_gold_ore":    { item: "minecraft:raw_gold",       min: 1, max: 1 },
    "minecraft:iron_ore":              { item: "minecraft:raw_iron",       min: 1, max: 1 },
    "minecraft:deepslate_iron_ore":    { item: "minecraft:raw_iron",       min: 1, max: 1 },
    "minecraft:ancient_debris":        { item: "minecraft:ancient_debris", min: 1, max: 1 }
};

// Varre a área ANTES de apagar e dropa os itens dos minérios
function coletarMinerios(dim, minX, minY, minZ, maxX, maxY, maxZ) {
    for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
            for (let z = minZ; z <= maxZ; z++) {
                let bloco;
                try { bloco = dim.getBlock({ x, y, z }); } catch (e) { continue; }
                if (!bloco) continue;

                const regra = MINERIOS[bloco.typeId];
                if (!regra) continue;

                // Quantidade base aleatória
                let qtd = regra.min + Math.floor(Math.random() * (regra.max - regra.min + 1));
                qtd = Math.min(64, qtd); // limite de uma stack

                try {
                    dim.spawnItem(new ItemStack(regra.item, qtd), { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
                } catch (e) {
                    reportarErro("super_destruidor:minerio", e);
                }
            }
        }
    }
}

// ==========================================
// 7. SUPER DESTRUIDOR (10 blocos ao redor, 20 blocos para baixo, destrói até Bedrock!)
// ==========================================
world.beforeEvents.itemUseOn.subscribe((event) => {
    const { itemStack, block, player } = event;
    if (!block || block.typeId !== "calca14:super_destruidor") return;
    if (!itemStack || itemStack.typeId !== "minecraft:flint_and_steel") return;

    // Cancela o fogo normal da pederneira e inicia a contagem de detonação
    event.cancel = true;

    const dim = block.dimension;
    const centroX = Math.floor(block.location.x);
    const centroY = Math.floor(block.location.y);
    const centroZ = Math.floor(block.location.z);

    system.run(() => {
        try {
            dim.runCommandAsync(`playsound random.fuse @a ${centroX} ${centroY} ${centroZ} 1 1`);
            dim.spawnParticle("minecraft:huge_explosion_emitter", { x: centroX + 0.5, y: centroY + 0.5, z: centroZ + 0.5 });
            if (player) {
                player.sendMessage("§c§l[Super Destruidor] §eAcionado! Você tem §f5 SEGUNDOS §epara se afastar para longe!");
            }
        } catch (e) { reportarErro("super_destruidor:inicio", e); }

        // Beeps de contagem a cada segundo para o jogador saber o tempo exato
        for (let seg = 1; seg <= 4; seg++) {
            system.runTimeout(() => {
                try {
                    dim.runCommandAsync(`playsound note.pling @a ${centroX} ${centroY} ${centroZ} 1 ${1 + seg * 0.2}`);
                    dim.spawnParticle("minecraft:lava_particle", { x: centroX + 0.5, y: centroY + 1.2, z: centroZ + 0.5 });
                } catch (e) { reportarErro("super_destruidor:beep", e); }
            }, seg * 20);
        }

        // Aguarda 5 segundos (100 ticks) para tempo confortável de fuga
        system.runTimeout(() => {
            try {
                // Remove o próprio bloco destruidor primeiro
                dim.runCommandAsync(`setblock ${centroX} ${centroY} ${centroZ} air`);

                // Raio: 10 blocos para cada lado em X e Z, 20 blocos para baixo em Y
                const raioHorizontal = 10;
                const profundidadeAbaixo = 20;

                const minX = centroX - raioHorizontal;
                const maxX = centroX + raioHorizontal;
                const minZ = centroZ - raioHorizontal;
                const maxZ = centroZ + raioHorizontal;
                const minY = Math.max(-64, centroY - profundidadeAbaixo);
                const maxY = centroY + 2; // limpa também 2 blocos logo acima da base

                // Coleta os minérios da área antes de apagar tudo
                coletarMinerios(dim, minX, minY, minZ, maxX, maxY, maxZ);

                // Utiliza fill de ar em fatias seguras para performance instantânea
                for (let y = maxY; y >= minY; y -= 5) {
                    const yEnd = Math.max(minY, y - 4);
                    // O comando fill no Bedrock substitui tudo sem exceção, inclusive bedrock!
                    dim.runCommandAsync(`fill ${minX} ${yEnd} ${minZ} ${maxX} ${y} ${maxZ} air replace`);
                }

                // Explosão colossal e efeitos sonoros estrondosos
                dim.spawnParticle("minecraft:huge_explosion_emitter", { x: centroX + 0.5, y: centroY, z: centroZ + 0.5 });
                dim.spawnParticle("minecraft:sonic_explosion", { x: centroX + 0.5, y: centroY, z: centroZ + 0.5 });
                dim.runCommandAsync(`playsound random.explode @a ${centroX} ${centroY} ${centroZ} 1 0.6`);
                dim.runCommandAsync(`playsound ambient.weather.thunder @a ${centroX} ${centroY} ${centroZ} 1 0.8`);
                if (player) {
                    player.sendMessage("§4§l[Super Destruidor] §cCratera aberta com sucesso! (10 blocos de raio x 20 de profundidade)");
                }
            } catch (e) {
                reportarErro("super_destruidor:detonar", e);
            }
        }, 100);
    });
});

// ==========================================
// 8. LIVRO GUIA E MAPA DE DOMOS
// ==========================================
const LIVRO_GUIA_LINHAS = [
    "§b§l=== Livro Guia: Perigo Villager ===",
    "§e§lDomo da Proteção: §fColoque o bloco (receita: vidro ao redor de uma tocha). Ele elimina todo monstro num raio de 64 blocos. Dentro dele aparece a distância até a borda.",
    "§e§lPoção do Superman: §fDá força, velocidade, resistência e outros efeitos por 3 horas. Com a élitra, você voa com impulso na direção que olha.",
    "§e§lÂncora de Retorno: §fColoque quantas quiser para salvar pontos de retorno. Use o Amuleto para voltar (com 2+ âncoras abre o menu de escolha; agache para renomear ou remover).",
    "§e§lArco e Besta de Fogo: §fA flecha de fogo destrói o monstro que atingir com um raio.",
    "§e§lTotem da Morte: §fSegure na mão principal ou na outra mão para atingir monstros num raio de 15 blocos.",
    "§e§lSuper Destruidor: §fAcione com isqueiro. Você tem 5 segundos para fugir antes da explosão, que abre uma cratera de 10 blocos de raio e 20 de profundidade.",
    "§e§lMapa dos Domos: §fSegure na mão para ver suas coordenadas e o domo mais próximo ao vivo. Use para abrir o mapa 2D com zoom e todas as coordenadas."
];

const ESCALAS_MAPA = [25, 50, 100, 250];

function encontrarDomoMaisProximo(player) {
    let melhor = null;
    for (const [, domo] of domosProtecao) {
        if (domo.dim !== player.dimension.id) continue;
        const dx = domo.x + 0.5 - player.location.x;
        const dy = domo.y + 0.5 - player.location.y;
        const dz = domo.z + 0.5 - player.location.z;
        const dist = Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz));
        if (!melhor || dist < melhor.dist) {
            melhor = { domo, dist, dir: direcaoCardeal(dx, dz) };
        }
    }
    return melhor;
}

function construirGradeMapa(player, escala) {
    const raioCelulas = 4; // Grade 9x9 centrada no jogador
    const tamanho = raioCelulas * 2 + 1;
    const grade = Array.from({ length: tamanho }, () => Array(tamanho).fill("empty"));
    grade[raioCelulas][raioCelulas] = "player";

    for (const [, domo] of domosProtecao) {
        if (domo.dim !== player.dimension.id) continue;
        const dx = domo.x + 0.5 - player.location.x;
        const dz = domo.z + 0.5 - player.location.z;
        const gx = Math.round(dx / escala);
        const gz = Math.round(dz / escala);

        if (Math.abs(gx) <= raioCelulas && Math.abs(gz) <= raioCelulas) {
            const col = gx + raioCelulas;
            const row = gz + raioCelulas;
            grade[row][col] = (gx === 0 && gz === 0) ? "player_dome" : "dome";
        } else {
            const cx = Math.max(-raioCelulas, Math.min(raioCelulas, gx)) + raioCelulas;
            const cz = Math.max(-raioCelulas, Math.min(raioCelulas, gz)) + raioCelulas;
            if (grade[cz][cx] === "empty") grade[cz][cx] = "edge";
        }
    }

    const cores = {
        empty: "§8■",
        player: "§a■",
        dome: "§b■",
        player_dome: "§e■",
        edge: "§6■"
    };

    return grade.map((linha) => linha.map((c) => cores[c]).join("")).join("\n");
}

function formatarInfoDomo(player, domo, indice) {
    const dimNome = nomeDimensao(domo.dim);
    if (player.dimension.id !== domo.dim) {
        return `§b[${indice}] §f${dimNome} §a(${domo.x}, ${domo.y}, ${domo.z}) §7• outra dim.`;
    }
    const dx = domo.x + 0.5 - player.location.x;
    const dy = domo.y + 0.5 - player.location.y;
    const dz = domo.z + 0.5 - player.location.z;
    const dist = Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz));
    const dir = direcaoCardeal(dx, dz);
    return `§b[${indice}] §f${dimNome} §a(${domo.x}, ${domo.y}, ${domo.z}) §7• ${dist}b (${dir})`;
}

function enviarListaDomosChat(player) {
    const px = Math.floor(player.location.x);
    const py = Math.floor(player.location.y);
    const pz = Math.floor(player.location.z);
    player.sendMessage(`§b§l[Mapa dos Domos] §fSua posição: §a(${px}, ${py}, ${pz}) §7[${nomeDimensao(player.dimension.id)}]`);
    if (domosProtecao.size === 0) {
        player.sendMessage("§7Nenhum domo registrado no mundo.");
        return;
    }
    let i = 1;
    for (const [, domo] of domosProtecao) {
        player.sendMessage(formatarInfoDomo(player, domo, i));
        i++;
    }
}

function abrirMapaDomos(player, escala = 50) {
    const px = Math.floor(player.location.x);
    const py = Math.floor(player.location.y);
    const pz = Math.floor(player.location.z);
    let olhar = "";
    try {
        const view = player.getViewDirection();
        olhar = ` | Olhando: §f${direcaoCardeal(view.x, view.z)}`;
    } catch (e) {}

    const linhas = [
        `§fVocê: §aX: ${px}, Y: ${py}, Z: ${pz} §7(${nomeDimensao(player.dimension.id)}${olhar}§7)`,
        `§7Escala: §f1 ■ = ${escala} blocos  §7|  Norte (N) ↑`,
        "",
        construirGradeMapa(player, escala),
        "§7S ↓  |  ← O / L →",
        "§a■ §7Você   §b■ §7Domo   §6■ §7Fora da borda   §e■ §7No domo",
        ""
    ];

    if (domosProtecao.size === 0) {
        linhas.push("§7Nenhum domo registrado no mundo.");
    } else {
        linhas.push(`§b§lDomos (${domosProtecao.size}):`);
        let i = 1;
        for (const [, domo] of domosProtecao) {
            linhas.push(formatarInfoDomo(player, domo, i));
            i++;
        }
    }

    const form = new ActionFormData()
        .title("Mapa dos Domos")
        .body(linhas.join("\n"));

    for (const esc of ESCALAS_MAPA) {
        const prefixo = esc === escala ? "§a▸ " : "";
        form.button(`${prefixo}Escala: ${esc} blocos/■`);
    }
    form.button("§eEnviar coordenadas no chat");
    form.button("§7Fechar");

    form.show(player).then((res) => {
        if (res.canceled) return;
        if (res.selection < ESCALAS_MAPA.length) {
            abrirMapaDomos(player, ESCALAS_MAPA[res.selection]);
        } else if (res.selection === ESCALAS_MAPA.length) {
            enviarListaDomosChat(player);
        }
    }).catch((e) => reportarErro("mapa_domos:ui", e));
}

// Entrega o livro e o mapa só uma vez por jogador (no primeiro login)
world.afterEvents.playerSpawn.subscribe((event) => {
    if (!event.initialSpawn) return;
    const player = event.player;
    if (player.getDynamicProperty("recebeu_guia_v1")) return;
    try {
        const inv = player.getComponent("minecraft:inventory").container;
        for (const tipo of ["calca14:livro_guia", "calca14:mapa_domos"]) {
            const sobra = inv.addItem(new ItemStack(tipo, 1));
            if (sobra) player.dimension.spawnItem(sobra, player.location);
        }
        player.setDynamicProperty("recebeu_guia_v1", true);
        player.sendMessage("§b§l[Perigo Villager] §fVocê recebeu o Livro Guia e o Mapa dos Domos! Use-os com o botão direito.");
    } catch (e) {
        reportarErro("entregar_guia", e);
    }
});

// Uso do livro guia e do mapa dos domos
world.afterEvents.itemUse.subscribe((event) => {
    const { source: player, itemStack } = event;
    if (player.typeId !== "minecraft:player") return;

    if (itemStack.typeId === "calca14:livro_guia") {
        for (const linha of LIVRO_GUIA_LINHAS) player.sendMessage(linha);
        return;
    }

    if (itemStack.typeId === "calca14:mapa_domos") {
        abrirMapaDomos(player, 50);
    }
});

