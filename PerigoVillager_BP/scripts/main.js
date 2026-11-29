import { world, system, EquipmentSlot, GameMode } from "@minecraft/server";

// Controla erros já reportados para não spammar o chat
const errosReportados = new Set();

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
// UTILITÁRIO: Flash de luz na posição do monstro
// Coloca um bloco light[level=15] por 2 ticks e remove
// ==========================================
function flashLuz(dimension, pos) {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    dimension.runCommandAsync(`setblock ${x} ${y} ${z} light[block_light_level=15] replace air`);
    system.runTimeout(() => {
        dimension.runCommandAsync(`setblock ${x} ${y} ${z} air`);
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
                        
                        const posRaio = posicaoRaio(arrow.dimension, pos);
                        arrow.dimension.spawnEntity("minecraft:lightning_bolt", posRaio);
                        arrow.dimension.spawnParticle("minecraft:huge_explosion_emitter", pos);
                        arrow.dimension.spawnParticle("minecraft:electric_spark_particle", pos);
                        flashLuz(arrow.dimension, pos);
                        arrow.runCommandAsync("playsound ambient.weather.thunder @a ~ ~ ~ 1 1");
                        arrow.runCommandAsync("playsound random.explode @a ~ ~ ~ 1 1");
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
            const equipment = player.getComponent("minecraft:equippable");
            if (!equipment) continue;

            const mainhandItem = equipment.getEquipment(EquipmentSlot.Mainhand);
            const offhandItem = equipment.getEquipment(EquipmentSlot.Offhand);
            const temTotem = (mainhandItem && mainhandItem.typeId === "calca14:totem_morte") ||
                             (offhandItem && offhandItem.typeId === "calca14:totem_morte");

            if (!temTotem) continue;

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

                    const posRaio = posicaoRaio(player.dimension, pos);
                    player.dimension.spawnEntity("minecraft:lightning_bolt", posRaio);
                    player.dimension.spawnParticle("minecraft:huge_explosion_emitter", pos);
                    player.dimension.spawnParticle("minecraft:electric_spark_particle", pos);
                    flashLuz(player.dimension, pos);
                    player.runCommandAsync("playsound ambient.weather.thunder @a ~ ~ ~ 1 1");
                    player.runCommandAsync("playsound random.explode @a ~ ~ ~ 1 1");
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
        
        // Habilita voo se Education Edition estiver ativo
        player.runCommandAsync("ability @s mayfly true");
        
        player.sendMessage("§e§lVocê ganhou os poderes do Superman! Ao planar com a Élitro (Elytra), você tem propulsão infinita e voa como um foguete!");
    }
});

// ==========================================
// 4. VIGILÂNCIA DE PODERES, VOO CONTROLADO COM ÉLITRO E CONTADOR DO SUPERMAN
// ==========================================
// Mapa global: jogadorId → linha HUD do domo (atualizado pelo loop do domo)
const hudDomoLinhas = new Map();

system.runInterval(() => {
    const superJogadores = world.getPlayers({ tags: ["superman_ativo"] });

    for (const p of superJogadores) {
        const temResistencia = p.getEffect("minecraft:resistance");

        // Se a poção acabar, limpa a tag e desliga o voo se não estiver no criativo
        if (!temResistencia) {
            p.removeTag("superman_ativo");
            p.runCommandAsync("ability @s mayfly false");
            p.sendMessage("§c§lSeus poderes se esgotaram!");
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

                // 2. Velocidade controlada: só acelera se a velocidade estiver abaixo do limite (1.35)
                // Isso evita que o impulso acumule e dispare sem controle
                if (velAtual < 1.35) {
                    const forca = Math.max(0.08, 0.28 * (1 - (velAtual / 1.35)));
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
            }
        } catch (e) { reportarErro("superman:elytra_fly", e); }

        // ── HUD unificado: Superman + Domo (evita conflito de setActionBar) ──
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

        const linhaDomo = hudDomoLinhas.get(p.id);
        const hudFinal = linhaDomo
            ? `§b§l🛡 ${linhaDomo} §r§8| §e§lSuperman §r§7| §fPoderes: §a${tempoStr}`
            : `§e§lSuperman §r§7| §fPoderes: §a${tempoStr}`;

        p.onScreenDisplay.setActionBar(hudFinal);
    }

    // Para jogadores SEM superman ativo mas dentro de um domo, mostra só o HUD do domo
    for (const p of world.getPlayers()) {
        if (p.hasTag("superman_ativo")) continue; // já tratado acima
        const linhaDomo = hudDomoLinhas.get(p.id);
        if (linhaDomo) {
            p.onScreenDisplay.setActionBar(`§b§l🛡 ${linhaDomo}`);
        }
    }
}, 10);

// ==========================================
// 5. SISTEMA DE ÂNCORA E AMULETO DE RETORNO
// ==========================================
// Salva a posição exata quando o jogador coloca o bloco Âncora de Retorno
world.afterEvents.playerPlaceBlock.subscribe((event) => {
    const { player, block } = event;
    if (block.typeId === "calca14:ancora_retorno") {
        const posData = JSON.stringify({
            x: Math.floor(block.location.x) + 0.5,
            y: Math.floor(block.location.y) + 1.0,
            z: Math.floor(block.location.z) + 0.5,
            dim: block.dimension.id
        });
        player.setDynamicProperty("ancora_retorno_pos", posData);
        player.sendMessage(`§b§l[Âncora] §fPonto de retorno salvo em (${Math.floor(block.location.x)}, ${Math.floor(block.location.y)}, ${Math.floor(block.location.z)})!`);
        player.runCommandAsync("playsound block.respawn_anchor.charge @s ~ ~ ~ 1 1.2");
    }
});

// Teleporta para a âncora quando o jogador usa o Amuleto de Retorno
world.afterEvents.itemUse.subscribe((event) => {
    const { source: player, itemStack } = event;
    if (player.typeId !== "minecraft:player") return;
    if (itemStack.typeId !== "calca14:amuleto_retorno") return;

    const posStr = player.getDynamicProperty("ancora_retorno_pos");
    if (!posStr) {
        player.sendMessage("§c§l[Âncora] §fVocê ainda não colocou nenhuma Âncora de Retorno no mundo!");
        return;
    }

    try {
        const destino = JSON.parse(posStr);
        const targetDim = world.getDimension(destino.dim);
        player.runCommandAsync("playsound mob.endermen.portal @s ~ ~ ~ 1 1");
        player.teleport(
            { x: destino.x, y: destino.y, z: destino.z },
            { dimension: targetDim }
        );
        player.sendMessage("§b§l[Âncora] §aTeleportado de volta para sua Âncora!");
        targetDim.spawnParticle("minecraft:portal_reverse_particle", { x: destino.x, y: destino.y, z: destino.z });
    } catch (e) {
        reportarErro("amuleto_retorno", e);
    }
});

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
    } catch (e) {}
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
            }
        }
    } catch (e) {}
});

world.afterEvents.playerPlaceBlock.subscribe((event) => {
    const { block } = event;
    if (block.typeId === "calca14:domo_protecao") {
        const chave = getChaveDomo(block.dimension.id, block.location.x, block.location.y, block.location.z);
        domosProtecao.set(chave, {
            dim: block.dimension.id,
            x: Math.floor(block.location.x),
            y: Math.floor(block.location.y),
            z: Math.floor(block.location.z)
        });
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
                } catch (e) {}
            }
        }
    }
});

// Loop de proteção do domo: a cada 2 ticks elimina continuamente TODOS os monstros dentro do raio de 64 blocos
system.runInterval(() => {
    for (const [chave, domo] of domosProtecao) {
        try {
            const dim = world.getDimension(domo.dim);
            const centro = { x: domo.x + 0.5, y: domo.y + 0.5, z: domo.z + 0.5 };

            // Confirma se o bloco ainda existe no local
            const blocoAtual = dim.getBlock({ x: domo.x, y: domo.y, z: domo.z });
            if (!blocoAtual || blocoAtual.typeId !== "calca14:domo_protecao") {
                domosProtecao.delete(chave);
                continue;
            }

            // Partícula periódica no topo do bloco do domo e aura azulada
            if (system.currentTick % 20 === 0) {
                dim.spawnParticle("minecraft:endrod", { x: centro.x, y: centro.y + 0.6, z: centro.z });
            }

            // Exibe o limite do domo azulado em pontos rotativos (anel de 64 blocos com faíscas azuis elétricas)
            if (system.currentTick % 10 === 0) {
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

            // Coleta IDs dentro do domo para limpar depois quem saiu
            const idsDentro = new Set();

            for (const p of jogadoresDentro) {
                if (!p.isValid()) continue;
                idsDentro.add(p.id);

                // Calcula distância do jogador ao centro do domo
                const dx = p.location.x - centro.x;
                const dy = p.location.y - centro.y;
                const dz = p.location.z - centro.z;
                const dist = Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz));
                const distFronteira = 64 - dist;

                // Atualiza o mapa de HUD (será exibido pelo loop unificado do Superman a cada 10 ticks)
                hudDomoLinhas.set(p.id, `Domo Ativo §r§7| §fBorda: §a${distFronteira} blocos`);

                // Partículas de aura azul ao redor do jogador a cada 1 segundo
                if (system.currentTick % 20 === 0) {
                    p.runCommandAsync("particle minecraft:blue_flame_particle ~ ~1 ~");
                    p.runCommandAsync("particle minecraft:endrod ~ ~0.5 ~");
                }
            }

            // Remove do mapa jogadores que saíram do raio do domo
            for (const [playerId] of hudDomoLinhas) {
                if (!idsDentro.has(playerId)) {
                    hudDomoLinhas.delete(playerId);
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
}, 1);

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
        } catch (e) {}

        // Beeps de contagem a cada segundo para o jogador saber o tempo exato
        for (let seg = 1; seg <= 4; seg++) {
            system.runTimeout(() => {
                try {
                    dim.runCommandAsync(`playsound note.pling @a ${centroX} ${centroY} ${centroZ} 1 ${1 + seg * 0.2}`);
                    dim.spawnParticle("minecraft:lava_particle", { x: centroX + 0.5, y: centroY + 1.2, z: centroZ + 0.5 });
                } catch (e) {}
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