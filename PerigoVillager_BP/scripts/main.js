import { world, system, EquipmentSlot, GameMode, ItemStack, BlockPermutation, EnchantmentType } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { iniciarVilas, listarVilas, vilaConstruidaMaisProxima, vilaPlanejadaMaisProxima } from "./vilas.js";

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

// --- Elytra do Superman: dada ao beber a Poção do Superman ---
// A Elytra é "toda encantada": Inquebrável III (Unbreaking III) +
// Remendo I (Mending I), com o nome "Elytra do Superman".
// Regras:
// - Se o jogador JÁ tiver essa Elytra encantada (vestida ou no
//   inventário), NÃO ganha outra — continua com a mesma.
// - Se não tiver, ganha uma: vai direto para o slot de peito se ele
//   estiver vazio, senão vai para o inventário.
// - Quando os poderes acabam, some SÓ a Elytra que FOI DADA nesta
//   ativação. Para distinguir da Elytra própria do jogador, a entrega
//   é registrada numa dynamic property ("elytra_superman_dada") e a
//   Elytra dada é identificada pelo nome + os 2 encantamentos. Uma
//   Elytra própria (sem nome/encantamentos do Superman, ou uma
//   Elytra do Superman que o jogador já tinha antes de beber a
//   poção) nunca é removida no fim dos poderes.
const NOME_ELYTRA_SUPERMAN = "Elytra do Superman";
const PROP_ELYTRA_SUPERMAN_DADA = "elytra_superman_dada";

function ehElytraSuperman(item) {
    if (!item || item.typeId !== "minecraft:elytra") return false;
    try {
        if (item.nameTag !== NOME_ELYTRA_SUPERMAN) return false;
    } catch (e) { return false; }
    // Nome certo: confere os 2 encantamentos quando o componente existe.
    try {
        const enc = item.getComponent("minecraft:enchantable");
        if (!enc) return true; // sem componente: vale só o nome
        const inquebravel = enc.getEnchantment("unbreaking");
        const remendo = enc.getEnchantment("mending");
        const nivelInq = inquebravel ? inquebravel.level : 0;
        const nivelRem = remendo ? remendo.level : 0;
        return nivelInq >= 3 && nivelRem >= 1;
    } catch (e) { return true; }
}

function temElytraSuperman(player) {
    try {
        const equipamento = player.getComponent("minecraft:equippable");
        if (equipamento && ehElytraSuperman(equipamento.getEquipment(EquipmentSlot.Chest))) return true;
    } catch (e) {}
    try {
        const inv = player.getComponent("minecraft:inventory");
        if (inv && inv.container) {
            for (let i = 0; i < inv.container.size; i++) {
                if (ehElytraSuperman(inv.container.getItem(i))) return true;
            }
        }
    } catch (e) {}
    return false;
}

function criarElytraSuperman() {
    const elytra = new ItemStack("minecraft:elytra", 1);
    try { elytra.nameTag = NOME_ELYTRA_SUPERMAN; } catch (e) {}
    try {
        const enc = elytra.getComponent("minecraft:enchantable");
        if (enc) {
            for (const [tipo, nivel] of [["unbreaking", 3], ["mending", 1]]) {
                try {
                    const encTipo = new EnchantmentType(tipo);
                    if (typeof enc.canAddEnchantment === "function" && !enc.canAddEnchantment({ type: encTipo, level: nivel })) continue;
                    enc.addEnchantment({ type: encTipo, level: nivel });
                } catch (e) { /* encantamento não aplicado: a Elytra continua válida */ }
            }
        }
    } catch (e) {}
    return elytra;
}

// Dá a Elytra do Superman se o jogador ainda não tiver uma.
// Retorna true se deu (e registra que foi dada), false se já tinha.
function darElytraSuperman(player) {
    try {
        if (temElytraSuperman(player)) return false;
        const elytra = criarElytraSuperman();
        const equipamento = player.getComponent("minecraft:equippable");
        // Slot de peito vazio: já veste a Elytra, pronta para planar.
        if (equipamento && !equipamento.getEquipment(EquipmentSlot.Chest)) {
            try {
                equipamento.setEquipment(EquipmentSlot.Chest, elytra);
                player.setDynamicProperty(PROP_ELYTRA_SUPERMAN_DADA, true);
                return true;
            } catch (e) {}
        }
        // Peito ocupado: vai para o inventário.
        try {
            const inv = player.getComponent("minecraft:inventory");
            if (inv && inv.container) {
                const sobra = inv.container.addItem(elytra);
                if (!sobra) {
                    player.setDynamicProperty(PROP_ELYTRA_SUPERMAN_DADA, true);
                    return true;
                }
            }
        } catch (e) {}
    } catch (e) { reportarErro("superman:dar_elytra", e); }
    return false;
}

// Remove a Elytra do Superman SOMENTE se ela foi dada nesta ativação
// (dynamic property marcada na entrega). A Elytra própria do jogador
// — ou uma Elytra do Superman que ele já tinha antes — não é tocada.
function removerElytraSupermanDada(player) {
    try {
        if (!player.getDynamicProperty(PROP_ELYTRA_SUPERMAN_DADA)) return;
    } catch (e) { return; }
    let removeu = false;
    try {
        const equipamento = player.getComponent("minecraft:equippable");
        if (equipamento && ehElytraSuperman(equipamento.getEquipment(EquipmentSlot.Chest))) {
            try { equipamento.setEquipment(EquipmentSlot.Chest, undefined); removeu = true; } catch (e) {}
        }
    } catch (e) {}
    try {
        const inv = player.getComponent("minecraft:inventory");
        if (inv && inv.container) {
            for (let i = 0; i < inv.container.size; i++) {
                if (ehElytraSuperman(inv.container.getItem(i))) {
                    try { inv.container.setItem(i, undefined); removeu = true; } catch (e) {}
                }
            }
        }
    } catch (e) {}
    // Mesmo se a Elytra não estiver mais com o jogador (jogou fora,
    // guardou num baú), limpa o registro — não há nada para remover.
    try { player.setDynamicProperty(PROP_ELYTRA_SUPERMAN_DADA, undefined); } catch (e) {}
    return removeu;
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

// Vilas do Perigo (cerejeira): geração, registro e construção em vilas.js
iniciarVilas({ reportarErro });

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

        // Entrega a Elytra do Superman (só se o jogador ainda não tiver
        // essa Elytra encantada). Ela some quando os poderes acabarem
        // (ver vigilância) — só some a Elytra dada aqui, nunca a própria.
        darElytraSuperman(player);

        // Habilita voo se Education Edition estiver ativo
        player.runCommandAsync("ability @s mayfly true");

        player.sendMessage("§e§lVocê ganhou os poderes do Superman! Ao planar com a Élitro (Elytra), você tem propulsão infinita e voa como um foguete!");
        player.sendMessage("§b§l[Superman] §fVocê recebeu a Elytra do Superman (Inquebrável III + Remendo I)! Se já tinha essa Elytra, continua com a mesma. Ela some quando os poderes acabarem!");
    }
});

// ==========================================
// 3B. PODERES DO SUPERMAN: VISÃO DE CALOR E SOPRO CONGELANTE — REMOVIDOS
// Os 2 poderes foram removidos (inúteis, na avaliação do jogador).
// No lugar deles, a Poção do Superman dá a Elytra do Superman
// (ver seção acima). A regeneração da Elytra voando continua abaixo.
// ==========================================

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
            // A Elytra do Superman some junto com os poderes — SÓ a que
            // foi dada ao beber a poção. A Elytra própria do jogador
            // (ou uma Elytra do Superman que ele já tinha) fica.
            removerElytraSupermanDada(p);
            p.sendMessage("§c§lSeus poderes se esgotaram!");
            p.sendMessage("§c§l[Superman] §fA Elytra do Superman sumiu junto com os poderes.");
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
            const vilaHud = vilaConstruidaMaisProxima(p) || vilaPlanejadaMaisProxima(p);
            if (vilaHud) {
                const nomeVila = vilaHud.vila ? vilaHud.vila.nome : `${vilaHud.candidata.nome} (planejada)`;
                partes.push(`§d🌸 ${nomeVila}: §f${vilaHud.dist}b §e${direcaoCardeal(vilaHud.dx, vilaHud.dz)}`);
            }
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

function carregarAncoras(player) {
    // Lista COMPARTILHADA: fica no mundo, não no jogador — qualquer
    // jogador com o Amuleto de Retorno vê e usa as âncoras de todos.
    let lista = [];
    try {
        const raw = world.getDynamicProperty(PROP_ANCORAS_LISTA);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) lista = parsed;
        }
    } catch (e) {
        reportarErro("ancora:carregar", e);
    }

    // Migração: âncoras que ainda estavam salvas só no jogador passam
    // para a lista compartilhada do mundo (uma vez por jogador).
    if (player) {
        try {
            let migrou = false;
            const antigaRaw = player.getDynamicProperty(PROP_ANCORAS_LISTA);
            if (antigaRaw) {
                const antigas = JSON.parse(antigaRaw);
                if (Array.isArray(antigas)) {
                    for (const a of antigas) {
                        const jaExiste = lista.some(
                            (x) => x.dim === a.dim && x.bx === a.bx && x.by === a.by && x.bz === a.bz
                        );
                        if (!jaExiste) { lista.push(a); migrou = true; }
                    }
                }
                player.setDynamicProperty(PROP_ANCORAS_LISTA, undefined);
            }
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
                        migrou = true;
                    }
                }
                player.setDynamicProperty(PROP_ANCORA_LEGADA, undefined);
            }
            if (migrou) salvarAncoras(lista);
        } catch (e) {
            reportarErro("ancora:migrar", e);
        }
    }
    return lista;
}

function salvarAncoras(ancoras) {
    try {
        world.setDynamicProperty(PROP_ANCORAS_LISTA, JSON.stringify(ancoras));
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
    const ancoras = carregarAncoras(player);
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
        const atualizadas = carregarAncoras(player);
        if (!atualizadas[idx]) return;
        const nomeAntigo = atualizadas[idx].nome;
        atualizadas[idx].nome = novoNome;
        salvarAncoras(atualizadas);
        player.sendMessage(`§b§l[Âncora] §f"${nomeAntigo}" renomeada para "${novoNome}".`);
    }).catch((e) => reportarErro("ancora:renomear", e));
}

function abrirMenuRemoverAncora(player) {
    const ancoras = carregarAncoras(player);
    if (ancoras.length === 0) return;

    const form = new ActionFormData()
        .title("Remover Âncora")
        .body("Selecione uma âncora para remover da lista compartilhada:");

    for (const a of ancoras) {
        form.button(`§c${a.nome}\n§8${nomeDimensao(a.dim)} (${a.bx}, ${a.by}, ${a.bz})`);
    }

    form.show(player).then((res) => {
        if (res.canceled) return;
        const atualizadas = carregarAncoras(player);
        const removida = atualizadas.splice(res.selection, 1)[0];
        if (!removida) return;
        salvarAncoras(atualizadas);
        player.sendMessage(`§e§l[Âncora] §f"${removida.nome}" removida da lista.`);
    }).catch((e) => reportarErro("ancora:remover_menu", e));
}

function abrirMenuAncoras(player) {
    const ancoras = carregarAncoras(player);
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
        const atuais = carregarAncoras(player);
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

    const ancoras = carregarAncoras(player);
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
        salvarAncoras(ancoras);
        player.sendMessage(`§b§l[Âncora] §f"${nome}" salva em (${bx}, ${by}, ${bz})! (${ancoras.length} ativa(s))`);
    } else {
        player.sendMessage(`§b§l[Âncora] §f"${existente.nome}" confirmada em (${bx}, ${by}, ${bz})!`);
    }
    player.runCommandAsync("playsound block.respawn_anchor.charge @s ~ ~ ~ 1 1.2");
});

// Remove a âncora da lista COMPARTILHADA quando o bloco é quebrado
world.afterEvents.playerBreakBlock.subscribe((event) => {
    const { block, brokenBlockPermutation } = event;
    const typeId = brokenBlockPermutation ? brokenBlockPermutation.type.id : block.typeId;
    if (typeId !== "calca14:ancora_retorno") return;

    const bx = Math.floor(block.location.x);
    const by = Math.floor(block.location.y);
    const bz = Math.floor(block.location.z);
    const dim = block.dimension.id;

    const ancoras = carregarAncoras();
    const removidas = ancoras.filter((a) => a.dim === dim && a.bx === bx && a.by === by && a.bz === bz);
    if (removidas.length === 0) return;

    const restantes = ancoras.filter((a) => !(a.dim === dim && a.bx === bx && a.by === by && a.bz === bz));
    salvarAncoras(restantes);
    for (const r of removidas) {
        for (const p of world.getPlayers()) {
            p.sendMessage(`§e§l[Âncora] §f"${r.nome}" em (${bx}, ${by}, ${bz}) foi removida.`);
        }
    }
});
// Teleporta ou abre menu de seleção ao usar o Amuleto de Retorno
world.afterEvents.itemUse.subscribe((event) => {
    const { source: player, itemStack } = event;
    if (player.typeId !== "minecraft:player") return;
    if (itemStack.typeId !== "calca14:amuleto_retorno") return;

    const ancoras = carregarAncoras(player);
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
                // A iluminação por blocos de luz foi REMOVIDA (ela
                // impedia o nascimento de mobs e derretia a neve):
                // ao carregar o mundo, agenda a REMOÇÃO de todas as
                // luzes antigas registradas em domo.luzes.
                // agendarRemocaoLuzesDomo usa a lista persistida e
                // depois zera o registro.
                agendarRemocaoLuzesDomo(domo);
            }
        }
    } catch (e) { reportarErro("carregar_domos", e); }
});

// ==========================================
// 6B. DOMOS INICIAIS: 10 domos ao criar o mundo
// ==========================================
// Na PRIMEIRA carga do mundo com o addon (mundo novo ou addon
// adicionado num mundo existente), cria 10 domos de proteção:
// - 1 OBRIGATÓRIO no spawn (1.5.2): a 8-24 blocos do ponto de
//   nascimento, então o spawn nasce DENTRO do raio de 64 do domo.
//   Antes era 20-100 blocos (spawn podia ficar fora do domo) e se
//   o ponto caísse na água ele ficava pendente para sempre.
// - 7 em biomas onde vila nasce (planície, deserto, savana, taiga,
//   taiga nevada) — aproximação: o script do Bedrock não tem como
//   localizar vilas de verdade, então sorteia nesses biomas.
// - 2 em lugar aleatório no mapa.
// A marca "domos_iniciais_gerados" no mundo garante que só acontece
// uma vez — recarregar o mundo não cria outros 10.
// Cada domo é o bloco calca14:domo_protecao colocado no chão e
// registrado como um domo normal: dá visão noturna, mata monstros e
// pode ser desativado quebrando o bloco.
// Chunks longe do spawn podem não estar carregados na primeira carga:
// os domos pendentes ficam numa fila e são colocados assim que o chunk
// carregar (quando alguém chegar perto), sem duplicar.
const PROP_DOMOS_INICIAIS = "domos_iniciais_gerados";
const PROP_DOMOS_PENDENTES = "domos_iniciais_pendentes";
const PROP_DOMO_SPAWN = "domo_spawn_obrigatorio";
const BIOMAS_VILA = ["plains", "desert", "savanna", "taiga", "snowy_plains"];

function sortearPontoDomo(spawn, distMin, distMax) {
    const ang = Math.random() * Math.PI * 2;
    const dist = distMin + Math.random() * (distMax - distMin);
    return {
        x: Math.floor(spawn.x + Math.cos(ang) * dist),
        z: Math.floor(spawn.z + Math.sin(ang) * dist)
    };
}

function ehBiomaVila(dim, x, z) {
    // getBiome pode não existir em algumas versões: nesse caso aceita
    // qualquer bioma em vez de quebrar a geração.
    try {
        const bioma = dim.getBiome({ x, y: 64, z });
        return bioma ? BIOMAS_VILA.includes(bioma.id) : true;
    } catch (e) {
        return true;
    }
}

function encontrarChaoDomo(dim, x, z) {
    // Procura o chão de cima para baixo. Se o chunk não estiver
    // carregado, getBlock devolve undefined -> null (fica pendente).
    try {
        for (let y = 320; y > -60; y--) {
            const b = dim.getBlock({ x, y, z });
            if (!b) return null;
            // -1 = superfície é água/lava: trocar de ponto (antes
            // retornava null igual a chunk descarregado e o domo
            // ficava pendente para sempre).
            if (b.typeId === "minecraft:water" || b.typeId === "minecraft:lava") return -1;
            if (b.isAir) continue;
            if (b.typeId === "minecraft:snow_layer" || b.typeId === "minecraft:snow") continue;
            if (b.typeId.endsWith("_leaves") || b.typeId === "minecraft:leaves" || b.typeId === "minecraft:leaves2") continue;
            return y + 1;
        }
    } catch (e) { return null; }
    return null;
}

function colocarDomoInicial(dim, x, y, z) {
    try {
        dim.setBlockPermutation({ x, y, z }, BlockPermutation.resolve("calca14:domo_protecao"));
        const chave = getChaveDomo(dim.id, x, y, z);
        domosProtecao.set(chave, { dim: dim.id, x, y, z, luzes: [] });
        salvarDomosPersistidos();
        return true;
    } catch (e) {
        reportarErro("domo_inicial:colocar", e);
        return false;
    }
}

function gerarDomosIniciais() {
    try {
        if (world.getDynamicProperty(PROP_DOMOS_INICIAIS)) {
            // Mundo antigo (1.5.2): se nenhum domo cobre o spawn,
            // agenda o domo obrigatório uma única vez. Se o jogador
            // quebrar o bloco depois, não recria.
            if (!world.getDynamicProperty(PROP_DOMO_SPAWN)) {
                const spawn = world.getDefaultSpawnLocation();
                const cobre = [...domosProtecao.values()].some((d) =>
                    d.dim === "minecraft:overworld" &&
                    Math.hypot(d.x - spawn.x, d.z - spawn.z) <= 64);
                let pendentes = [];
                try { pendentes = JSON.parse(world.getDynamicProperty(PROP_DOMOS_PENDENTES) || "[]"); } catch (e) {}
                if (cobre) {
                    world.setDynamicProperty(PROP_DOMO_SPAWN, true);
                } else if (!pendentes.some((q) => q.tipo === "spawn")) {
                    const ponto = sortearPontoDomo(spawn, 8, 24);
                    pendentes.push({ x: ponto.x, z: ponto.z, tipo: "spawn" });
                    world.setDynamicProperty(PROP_DOMOS_PENDENTES, JSON.stringify(pendentes));
                }
            }
            return;
        }
        // Marca ANTES de gerar: se algo falhar no meio, a fila de
        // pendentes (persistida) continua o trabalho depois.
        world.setDynamicProperty(PROP_DOMOS_INICIAIS, true);
        const spawn = world.getDefaultSpawnLocation();
        const tipos = ["spawn", "vila", "vila", "vila", "vila", "vila", "vila", "vila", "aleatorio", "aleatorio"];
        const escolhidos = [];
        for (const tipo of tipos) {
            let ponto = null;
            for (let tentativa = 0; tentativa < 40 && !ponto; tentativa++) {
                const cand = tipo === "spawn"
                    ? sortearPontoDomo(spawn, 8, 24)
                    : sortearPontoDomo(spawn, 300, 2500);
                const longe = escolhidos.every((p) => Math.hypot(p.x - cand.x, p.z - cand.z) >= 150);
                if (longe) ponto = cand;
            }
            if (ponto) escolhidos.push({ x: ponto.x, z: ponto.z, tipo });
        }
        world.setDynamicProperty(PROP_DOMOS_PENDENTES, JSON.stringify(escolhidos));
    } catch (e) { reportarErro("domo_inicial:gerar", e); }
}

// Gera os domos na primeira carga (depois de carregar os domos salvos)
system.run(() => { gerarDomosIniciais(); });

// Fila de domos pendentes: coloca cada um assim que o chunk carregar
system.runInterval(() => {
    try {
        const raw = world.getDynamicProperty(PROP_DOMOS_PENDENTES);
        if (!raw) return;
        const pendentes = JSON.parse(raw);
        if (!Array.isArray(pendentes) || pendentes.length === 0) return;
        const dim = world.getDimension("minecraft:overworld");
        const restantes = [];
        for (const p of pendentes) {
            let x = p.x, z = p.z;
            if (p.tipo === "vila" && !ehBiomaVila(dim, x, z)) {
                let achou = false;
                for (let t = 0; t < 8 && !achou; t++) {
                    const nx = x + Math.floor((Math.random() - 0.5) * 400);
                    const nz = z + Math.floor((Math.random() - 0.5) * 400);
                    if (ehBiomaVila(dim, nx, nz)) { x = nx; z = nz; achou = true; }
                }
                // Se não achou bioma de vila por perto, coloca mesmo assim.
            }
            const y = encontrarChaoDomo(dim, x, z);
            if (y === null) { restantes.push(p); continue; } // chunk ainda não carregado
            if (y === -1) {
                // Caiu na água/lava: sorteia outro ponto (o do spawn
                // sempre a 8-24 blocos, para o spawn ficar dentro
                // do domo). Depois de muitas tentativas, coloca no
                // próprio ponto do spawn — obrigatório é obrigatório.
                const tentativas = (p.tentativas || 0) + 1;
                const spawn = world.getDefaultSpawnLocation();
                if (p.tipo === "spawn" && tentativas > 60) {
                    if (colocarDomoInicial(dim, Math.floor(spawn.x), Math.floor(spawn.y), Math.floor(spawn.z))) {
                        world.setDynamicProperty(PROP_DOMO_SPAWN, true);
                        for (const pl of world.getPlayers()) {
                            pl.sendMessage(`§b§l[Domo] §fDomo de proteção criado no spawn (${Math.floor(spawn.x)}, ${Math.floor(spawn.y)}, ${Math.floor(spawn.z)})!`);
                        }
                    } else {
                        restantes.push({ ...p, tentativas });
                    }
                    continue;
                }
                const novo = p.tipo === "spawn"
                    ? sortearPontoDomo(spawn, 8, 24)
                    : sortearPontoDomo(spawn, 300, 2500);
                restantes.push({ x: novo.x, z: novo.z, tipo: p.tipo, tentativas });
                continue;
            }
            if (colocarDomoInicial(dim, x, y, z)) {
                if (p.tipo === "spawn") world.setDynamicProperty(PROP_DOMO_SPAWN, true);
                for (const pl of world.getPlayers()) {
                    pl.sendMessage(`§b§l[Domo] §fDomo de proteção criado em (${x}, ${y}, ${z})!`);
                }
            } else {
                restantes.push(p);
            }
        }
        world.setDynamicProperty(PROP_DOMOS_PENDENTES, JSON.stringify(restantes));
    } catch (e) { reportarErro("domo_inicial:fila", e); }
}, 100);

// ==========================================
// 6A. VISÃO NOTURNA DENTRO DO DOMO (SEM BLOCOS DE LUZ)
// ==========================================
// ANTES o domo era iluminado com blocos minecraft:light_block nível 15
// numa grade. Isso foi REMOVIDO por dois motivos:
// - Bloco de luz impede o nascimento de mobs: desde a 1.18, no
//   Overworld mobs hostis só nascem com luz de bloco 0 — qualquer
//   nível 1+ já bloqueia. O domo é uma farm (mobs nascem dentro dele,
//   morrem e dropam itens), então a luz matava a farm.
// - A luz forte derretia a neve do chão no bioma de neve, e deixava
//   visível onde cada bloco de luz estava.
// AGORA, em vez de luz de bloco, o domo dá VISÃO NOTURNA (efeito no
// jogador) a quem estiver dentro do raio de 64 blocos e NÃO tiver os
// poderes do Superman:
// - É só visual: clareia a tela do jogador, mas NÃO muda a luz do
//   mapa — os mobs continuam nascendo dentro do domo à noite, a neve
//   não derrete, e caverna continua escura no mapa.
// - Quem tem a tag "superman_ativo" NÃO recebe a visão do domo (a
//   poção já dá visão noturna, amplifier 255, por 3 horas). Ao sair
//   do domo, a visão noturna só é removida de quem NÃO é Superman —
//   o efeito da poção nunca é tocado, então ninguém perde um poder
//   do Superman ao sair do domo.
// - Se um jogador SEM Superman beber a poção DENTRO do domo, a visão
//   do domo deixa de ser dele: na próxima passada do loop ele sai do
//   registro do domo sem que o efeito seja removido, e ao sair do
//   domo continua com a visão da poção.
// - Se os poderes do Superman acabarem DENTRO do domo, o loop volta
//   a dar a visão do domo (o jogador volta a ser "não Superman").
// As luzes antigas são removidas em lotes pela fila filaLuzesRemover
// (ver agendarRemocaoLuzesDomo / processarFilasLuzDomo): ao carregar
// o mundo, ao quebrar o bloco do domo, ou quando o loop detecta que
// o bloco sumiu. Nenhuma luz nova é colocada.
// Os utilitários colocarLuzInvisivel/removerLuzInvisivel continuam
// existindo porque o flashLuz (efeito do raio da flecha/totem, 2 ticks)
// ainda usa eles — o DOMO é que não usa mais.
// ==========================================
const RAIO_DOMO = 64;               // raio da esfera do domo
// CAUSA DO PISCAR (corrigido): a visão noturna do Minecraft pisca como
// aviso quando faltam ~10s (200 ticks) para o efeito acabar. Antes a
// duração era 400 ticks (20s) e a renovação só acontecia com <100 ticks
// (5s) restantes — ou seja, a cada ciclo o jogador passava ~5s na zona
// do piscar antes de renovar. Agora a duração é 1200 ticks (60s) e a
// renovação acontece com <600 ticks (30s) restantes: a duração nunca
// cai abaixo de 30s, bem longe da zona do piscar, e a renovação só
// estende um efeito que ainda está longe de acabar (sem reiniciar o
// fade de entrada). O loop do domo roda a cada 2 ticks, então a
// detecção dentro/fora nunca foi o problema — o intervalo já era curto.
const DURACAO_VISAO_DOMO = 1200;    // 60s: duração da visão noturna do domo
const RENOVAR_VISAO_DOMO = 600;     // renova quando faltam menos de 30s
const LOTE_LUZ_POR_PASSADA = 25;    // remoção de luzes antigas, em lotes

// Fila de remoção das luzes antigas: { dim, x, y, z, tentativas }.
const filaLuzesRemover = [];

// Jogadores com visão noturna DO DOMO (ids). Só entram aqui jogadores
// sem superman_ativo — a visão da poção nunca é registrada aqui.
const jogadoresComVisaoDomo = new Set();
// Jogadores dentro de algum domo NESTA passada do loop do domo.
const jogadoresDentroDeAlgumDomo = new Set();
// Passadas seguidas fora do domo por jogador (histerese na borda):
// só remove a visão depois de 20 passadas seguidas fora (40 ticks = 2s).
// Sem isso, um jogador parado perto do limite do domo entrava/saía do
// registro a cada passada e a visão piscava na borda.
const saidasDomoSeguidas = new Map();

// Aplica/renova a visão noturna do domo num jogador dentro do domo.
// NUNCA toca em quem tem superman_ativo (ele já tem a visão da poção).
function aplicarVisaoNoturnaDomo(player) {
    try {
        if (!player.isValid()) return;
        if (player.hasTag("superman_ativo")) {
            // Já tem a visão noturna da poção: não aplica a do domo e
            // tira o jogador do registro do domo SEM remover o efeito.
            jogadoresComVisaoDomo.delete(player.id);
            saidasDomoSeguidas.delete(player.id);
            return;
        }
        const efeito = player.getEffect("minecraft:night_vision");
        if (efeito && efeito.duration >= DURACAO_VISAO_DOMO) {
            // Visão noturna longa de outra fonte (ex.: poção de visão
            // noturna que o próprio jogador bebeu): não reivindica
            // o efeito — deixa ele como está e não registra no domo.
            return;
        }
        // Renova só quando ainda faltam menos de 30s (ou não existe):
        // nunca deixa a duração cair perto da zona do piscar (~10s) e
        // não reescreve o efeito a cada 2 ticks.
        if (!efeito || efeito.duration < RENOVAR_VISAO_DOMO) {
            player.addEffect("minecraft:night_vision", DURACAO_VISAO_DOMO, { amplifier: 0 });
        }
        jogadoresComVisaoDomo.add(player.id);
        saidasDomoSeguidas.set(player.id, 0);
    } catch (e) { reportarErro("domo:visao_noturna", e); }
}

// Tira a visão noturna do domo de quem saiu de todos os domos.
// Chamado ao fim de cada passada do loop do domo, DEPOIS de marcar
// quem está dentro. Só remove de quem NÃO é Superman: quem tem
// superman_ativo sai do registro sem que o efeito seja removido.
function atualizarVisaoNoturnaDomos() {
    try {
        for (const id of [...jogadoresComVisaoDomo]) {
            const p = world.getPlayers().find((pl) => pl.id === id);
            if (!p || !p.isValid()) { jogadoresComVisaoDomo.delete(id); saidasDomoSeguidas.delete(id); continue; }
            if (p.hasTag("superman_ativo")) { jogadoresComVisaoDomo.delete(id); saidasDomoSeguidas.delete(id); continue; }
            if (jogadoresDentroDeAlgumDomo.has(id)) { saidasDomoSeguidas.set(id, 0); continue; }
            // Fora do domo: só remove depois de 20 passadas seguidas
            // fora (40 ticks = 2s). Uma saída momentânea / oscilação
            // na borda não tira a visão — e não faz ela piscar.
            const foraSeguidas = (saidasDomoSeguidas.get(id) || 0) + 1;
            saidasDomoSeguidas.set(id, foraSeguidas);
            if (foraSeguidas < 20) continue;
            // Saiu do domo de verdade e não é Superman: remove só a visão do domo.
            try { p.removeEffect("minecraft:night_vision"); } catch (e) { reportarErro("domo:visao_sair", e); }
            jogadoresComVisaoDomo.delete(id);
            saidasDomoSeguidas.delete(id);
        }
    } catch (e) { reportarErro("domo:visao_atualizar", e); }
    jogadoresDentroDeAlgumDomo.clear();
}

// Agenda a remoção de todas as luzes ANTIGAS de um domo (limpeza em lotes).
// Só remove blocos que ainda são light_block — se o jogador construiu
// algo no lugar da luz, a construção é preservada.
function agendarRemocaoLuzesDomo(domo) {
    if (!domo.luzes) return;
    for (const pos of domo.luzes) {
        filaLuzesRemover.push({ dim: domo.dim, x: pos.x, y: pos.y, z: pos.z, tentativas: 0 });
    }
    domo.luzes = [];
}

// Processa um lote da fila de remoção de luzes antigas. Chamado pelo loop do domo.
function processarFilasLuzDomo() {
    // ── Remover luzes antigas ──
    for (let i = 0; i < LOTE_LUZ_POR_PASSADA && filaLuzesRemover.length > 0; i++) {
        const item = filaLuzesRemover.shift();
        try {
            const dim = world.getDimension(item.dim);
            const bloco = dim.getBlock({ x: item.x, y: item.y, z: item.z });
            if (!bloco) {
                // Chunk descarregado: tenta de novo depois (limite de tentativas).
                item.tentativas = (item.tentativas || 0) + 1;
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

                // Visão noturna do domo (só para quem NÃO é Superman):
                // marca o jogador como dentro de algum domo e aplica/
                // renova a visão noturna do domo. Quem tem superman_ativo
                // já tem a visão da poção — aplicarVisaoNoturnaDomo não
                // toca no efeito dele.
                jogadoresDentroDeAlgumDomo.add(p.id);
                aplicarVisaoNoturnaDomo(p);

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
    // Saída do domo: tira a visão noturna do domo de quem saiu (e só
    // de quem não é Superman — ver atualizarVisaoNoturnaDomos).
    atualizarVisaoNoturnaDomos();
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
    "§e§lMapa dos Domos: §fSegure na mão para ver suas coordenadas e o domo mais próximo ao vivo. Use para abrir o mapa 2D com zoom e todas as coordenadas.",
    "§d§lVilas do Perigo: §fVilas de madeira de cerejeira espalhadas pelo mundo, com Perigos morando e vendendo barato. O Mapa dos Domos mostra a vila construída mais próxima e a próxima vila planejada — voe até lá que ela é construída quando você chegar perto."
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

function listarDomosPendentes() {
    // Domos sorteados na primeira carga do mundo mas ainda sem chunk
    // carregado: existem só como plano (x, z, tipo) e viram bloco quando
    // alguém chegar perto. O mapa os mostra para o jogador saber para
    // onde ir, em vez de só aparecerem depois de colocados.
    try {
        const raw = world.getDynamicProperty(PROP_DOMOS_PENDENTES);
        if (!raw) return [];
        const lista = JSON.parse(raw);
        if (!Array.isArray(lista)) return [];
        return lista.filter((d) => d && Number.isFinite(d.x) && Number.isFinite(d.z));
    } catch (e) {
        return [];
    }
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

    // Domos pendentes (só existem como plano ainda): entram na grade com
    // cor própria, sem sobrescrever domo colocado nem o jogador.
    if (player.dimension.id === "minecraft:overworld") {
        for (const pend of listarDomosPendentes()) {
            const dx = pend.x + 0.5 - player.location.x;
            const dz = pend.z + 0.5 - player.location.z;
            const gx = Math.round(dx / escala);
            const gz = Math.round(dz / escala);
            if (Math.abs(gx) <= raioCelulas && Math.abs(gz) <= raioCelulas) {
                const col = gx + raioCelulas;
                const row = gz + raioCelulas;
                if (grade[row][col] === "empty") grade[row][col] = "pending";
            }
        }
    }

    // Vilas do Perigo: construídas (§c) e a planejada mais próxima
    // (§f), sem sobrescrever jogador/domo.
    if (player.dimension.id === "minecraft:overworld") {
        const marcarVila = (vx, vz, tipo) => {
            const dx = vx + 0.5 - player.location.x;
            const dz = vz + 0.5 - player.location.z;
            const gx = Math.round(dx / escala);
            const gz = Math.round(dz / escala);
            if (Math.abs(gx) <= raioCelulas && Math.abs(gz) <= raioCelulas) {
                const col = gx + raioCelulas;
                const row = gz + raioCelulas;
                if (grade[row][col] === "empty" || grade[row][col] === "pending" || grade[row][col] === "edge") {
                    grade[row][col] = tipo;
                }
            }
        };
        for (const vila of listarVilas()) marcarVila(vila.x, vila.z, "vila");
        const planejada = vilaPlanejadaMaisProxima(player);
        if (planejada) marcarVila(planejada.candidata.x, planejada.candidata.z, "vila_planejada");
    }

    const cores = {
        empty: "§8■",
        player: "§a■",
        dome: "§b■",
        pending: "§d■",
        player_dome: "§e■",
        edge: "§6■",
        vila: "§c■",
        vila_planejada: "§f■"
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

function formatarInfoDomoPendente(player, pend, indice) {
    // Pendente não tem altura (y) ainda nem bloco no mundo: mostra X/Z,
    // distância e direção a partir do jogador. Domos de vila podem mudar
    // um pouco de lugar ao serem colocados (busca por bioma de vila).
    if (player.dimension.id !== "minecraft:overworld") {
        return `§d[P${indice}] §fOverworld §a(${pend.x}, ~, ${pend.z}) §7• outra dim. §d• pendente`;
    }
    const dx = pend.x + 0.5 - player.location.x;
    const dz = pend.z + 0.5 - player.location.z;
    const dist = Math.floor(Math.sqrt(dx * dx + dz * dz));
    const dir = direcaoCardeal(dx, dz);
    const aprox = pend.tipo === "vila" ? " §7(aprox.)" : "";
    return `§d[P${indice}] §fOverworld §a(${pend.x}, ~, ${pend.z})${aprox} §7• ${dist}b (${dir}) §d• pendente`;
}

function linhasVilasMapa(player) {
    const linhas = [];
    const vilas = listarVilas();
    if (vilas.length > 0) {
        linhas.push(`§d§lVilas do Perigo (${vilas.length}):`);
        for (const vila of vilas) {
            if (player.dimension.id !== "minecraft:overworld") {
                linhas.push(`§d🌸 §f${vila.nome} §a(${vila.x}, ${vila.y}, ${vila.z}) §7• outra dim.`);
            } else {
                const dx = vila.x + 0.5 - player.location.x;
                const dz = vila.z + 0.5 - player.location.z;
                const dist = Math.floor(Math.hypot(dx, dz));
                linhas.push(`§d🌸 §f${vila.nome} §a(${vila.x}, ${vila.y}, ${vila.z}) §7• ${dist}b (${direcaoCardeal(dx, dz)})`);
            }
        }
    }
    const planejada = vilaPlanejadaMaisProxima(player);
    if (planejada) {
        linhas.push(`§f🌸 §f${planejada.candidata.nome} (planejada) §a(${planejada.candidata.x}, ~, ${planejada.candidata.z}) §7• ${planejada.dist}b (${direcaoCardeal(planejada.dx, planejada.dz)}) §7• voe até lá para gerar`);
    }
    return linhas;
}

function enviarListaDomosChat(player) {
    const px = Math.floor(player.location.x);
    const py = Math.floor(player.location.y);
    const pz = Math.floor(player.location.z);
    player.sendMessage(`§b§l[Mapa dos Domos] §fSua posição: §a(${px}, ${py}, ${pz}) §7[${nomeDimensao(player.dimension.id)}]`);
    const pendentes = listarDomosPendentes();
    if (domosProtecao.size === 0 && pendentes.length === 0 && listarVilas().length === 0) {
        player.sendMessage("§7Nenhum domo registrado no mundo.");
    }
    let i = 1;
    for (const [, domo] of domosProtecao) {
        player.sendMessage(formatarInfoDomo(player, domo, i));
        i++;
    }
    if (pendentes.length > 0) {
        player.sendMessage(`§d§lDomos pendentes (${pendentes.length}) — ainda não gerados, aparecem ao chegar perto:`);
        let j = 1;
        for (const pend of pendentes) {
            player.sendMessage(formatarInfoDomoPendente(player, pend, j));
            j++;
        }
    }
    for (const linha of linhasVilasMapa(player)) player.sendMessage(linha);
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
        "§a■ §7Você   §b■ §7Domo   §d■ §7Pendente   §6■ §7Fora da borda   §e■ §7No domo",
        "§c■ §7Vila do Perigo   §f■ §7Vila planejada",
        ""
    ];

    const pendentes = listarDomosPendentes();
    if (domosProtecao.size === 0 && pendentes.length === 0 && listarVilas().length === 0) {
        linhas.push("§7Nenhum domo registrado no mundo.");
    } else {
        if (domosProtecao.size > 0) {
            linhas.push(`§b§lDomos (${domosProtecao.size}):`);
            let i = 1;
            for (const [, domo] of domosProtecao) {
                linhas.push(formatarInfoDomo(player, domo, i));
                i++;
            }
        }
        if (pendentes.length > 0) {
            linhas.push(`§d§lDomos pendentes (${pendentes.length}) — ainda não gerados:`);
            let j = 1;
            for (const pend of pendentes) {
                linhas.push(formatarInfoDomoPendente(player, pend, j));
                j++;
            }
        }
    }
    linhas.push(...linhasVilasMapa(player));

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

