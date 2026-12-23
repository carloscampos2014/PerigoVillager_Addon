# Perigo Villager Addon

> "Quer comprar um relógio? Tenho um que marca as horas antes delas acontecerem."

Addon para Minecraft Bedrock que traz o **Perigo** (Todo Mundo Odeia o Chris) para o seu mundo. Um villager de procedência duvidosa que vende itens de elite por preço de lixo — tudo "caiu do caminhão".

---

## Como Invocar o Perigo

Para invocar o Perigo Villager, siga esses passos:

1. Coloque um bloco de **Dirt** no chão.
2. Posicione uma **Abóbora Entalhada** em cima da Dirt.
3. Olhe diretamente para a abóbora a menos de 3 blocos de distância.

O Perigo aparecerá e a abóbora + Dirt serão destruídas automaticamente.

> Dica: A receita de **2x Batata → 1x Abóbora** está disponível na bancada de trabalho para facilitar.

---

## Itens do Addon

### Arco de Fogo (`calca14:fire_bow`)
Arco customizado com durabilidade de 9999. Ao disparar, lança Super Flechas de Fogo.
- Crafting: Dirt + Cascalho + Graveto na bancada de trabalho.

### Super Flecha de Fogo (`calca14:fire_arrow`)
Projétil especial que, enquanto em voo, mata instantaneamente qualquer monstro num raio de 30 blocos com efeito visual de raio e explosão.
- Crafting: Cascalho + Graveto + Pedra na bancada de trabalho (rende 64 flechas).

### Poção do Superman (`calca14:pocao_superman`)
Ao ser consumida, aplica 11 efeitos por 3 horas: Regeneração, Absorção, Resistência, Resistência a Fogo, Respiração Aquática, Força, Pressa, Velocidade, Pulo, Visão Noturna e Queda Lenta.
- Crafting (com forma): Cana-de-Açúcar (topo) + Cana-de-Açúcar (meio) + Qualquer Poção (baixo), em coluna na bancada. Rende 4 poções.

### Âncora de Retorno (`calca14:ancora_retorno`) e Amuleto de Retorno (`calca14:amuleto_retorno`)
As âncoras são **compartilhadas**: qualquer jogador com o amuleto pode teleportar para qualquer âncora colocada no mundo, por qualquer jogador. Use o amuleto para abrir o menu de âncoras (teleportar, renomear ou remover). Quebrar o bloco da âncora remove ela para todo mundo.

### Domo de Proteção (`calca14:domo_protecao`)
Ao criar o mundo com o addon, **10 domos já nascem espalhados**: 1 obrigatório no spawn (a 8–24 blocos, cobrindo o ponto de nascimento), 7 em regiões onde vilas nascem e 2 em lugares aleatórios. Dentro do domo (raio de 64 blocos) os monstros morrem na hora e os jogadores sem os poderes do Superman ganham visão noturna. Quebrar o bloco do domo desativa ele.

---

## Sistema de Trocas (Caiu do Caminhão)

O Perigo oferece trocas extremamente baratas porque os itens... bem, você sabe de onde vieram.

### Tier 0 (disponível imediatamente)
| Você dá | Você recebe |
| :--- | :--- |
| 1x Pedra | Fire Bow (Power V, Punch II, Flame I, Infinity I...) |
| 1x Cascalho | Espada Netherite encantada |
| 1x Areia | Picareta Netherite encantada |
| 1x Carvão | Machado Netherite encantado |
| 1x Terra | 128x Maçã Dourada Encantada |
| 1x Pepita de Ferro | 16x Ender Pearl |
| 1x Pepita de Ouro | 12x Olho do Fim |
| 1x Esmeralda | 12x End Portal Frame |
| 1x Tronco de Carvalho | Capacete Netherite encantado |
| 1x Tronco de Bétula | Peitoral Netherite encantado |

### Tier 1 (após 1 XP de comércio)
| Você dá | Você recebe |
| :--- | :--- |
| 1x Tronco de Abeto | Calças Netherite encantadas |
| 1x Tronco de Selva | Botas Netherite encantadas |
| 1x Tronco de Acácia | Escudo encantado |
| 1x Tronco de Carvalho Escuro | Élitras encantadas |
| 1x Tronco de Mangue | 64x Foguete |
| 1x Tronco de Cerejeira | 64x Super Flecha de Fogo |
| 1x Paralelepípedo | 6x Totem da Eternidade |
| 1x Andesito | Tridente encantado |
| 1x Cana-de-Açúcar | 1x Poção do Superman |
| 1x Trigo | 64x Bloco de Obsidiana |
| 5x Diamante | 1x Totem da Morte |

---

## Receitas Auxiliares

| Receita | Ingredientes | Resultado |
| :--- | :--- | :--- |
| Batata → Abóbora | 2x Batata | 1x Abóbora |
| Pão → Ferro | 2x Pão | 20x Lingote de Ferro |

---

## Vilas do Perigo 🌸

Vilas normais espalhadas pelo mundo, mas com toda a madeira de **cerejeira** — aldeões morando nelas, e de vez em quando um Perigo infiltrado vendendo tudo barato (caiu do caminhão, né).

- **Várias pelo mundo**: cada região de 1792×1792 blocos tem 65% de chance de ter uma vila, sempre a pelo menos ~1500 blocos uma da outra.
- **Vila perto do spawn** (1.5.1): cada mundo tem 50% de chance (sorteio fixo por mundo) de ter uma vila a 384–704 blocos do spawn, apontada pelo marcador do mapa desde o começo do jogo.
- **Geração ao chegar perto**: a vila é construída quando você chega perto do ponto sorteado e **gera o próprio terreno** (1.4.4): plataforma de terra de raio 42 com borda em rampa e grama por cima — se o ponto cair em lago ou mar, vira uma ilha. Só construção existente no caminho desloca o ponto.
- **Estrutura** (1.5.0): as casas não são mais desenhadas pelo código — são construções feitas à mão no mundo modelo e copiadas bloco a bloco para cada vila: **Igreja** no centro (com o gato dela), praça com fonte e sino em frente à igreja, caminhos de cascalho até a porta de cada casa, postes com lamparina, cerejeiras decorativas e **6 casas em anel** alternando **Casa Pequena** e **Casa Ferreiro**, todas com a frente virada para o centro. Mobília, almofadas e o conteúdo dos baús (e do defumador/alto-forno da Casa Ferreiro) vêm junto com cada cópia.
- **Moradores**: aldeões normais, um por casa, que reivindicam a cama (e as bancadas da Casa Ferreiro) igual à vila vanilla. O Perigo é raro: 15% de chance por morador.
- **Mapa**: o Mapa dos Domos mostra as vilas já construídas (§c■) e a próxima vila planejada (§f■) — voe até o ponto indicado que ela nasce quando você chegar perto. Se o ponto cair no mar ou em terreno ruim, o marcador muda para o próximo ponto da região e você é avisado no chat com o motivo (ex.: `agua 80%`, `desnivel 18`). Desde a 1.4.4 cada mundo sorteia um sal próprio, então vilas nascem em lugares diferentes em cada mundo (mundo antigo mantém os lugares já planejados), e vila inundada de qualquer versão (inclusive 1.4.4) é reconstruída sobre a plataforma ao chegar perto dela. Desde a 1.4.5 a plataforma é construída e conferida seca (centro e lotes das casas) antes de qualquer casa ser colocada — se não secar, as casas não nascem embaixo d'água e o chat explica o motivo, com piso, nível da água e blocos aplicados/pulados/falhas.

---

## Idiomas Suportados

`pt_BR` · `en_US` · `es_ES` · `es_MX`

---

## Estrutura do Projeto

```
PerigoVillager_BP/   — Behavior Pack (entidades, itens, receitas, scripts, trading)
PerigoVillager_RP/   — Resource Pack (texturas, modelos, animações, localização)
```

## Instalação

1. Baixe ou clone este repositório.
2. Copie `PerigoVillager_BP` e `PerigoVillager_RP` para a pasta de development packs do seu Minecraft Bedrock.
3. Ative ambos os pacotes nas configurações do seu mundo.
