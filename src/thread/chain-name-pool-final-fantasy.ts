/**
 * The pool new chains draw their names from since home-base-13h2s.9. Justin,
 * 2026-11-30: "Instead of simpsons characters, let's now use characters,
 * places, items, material/magic, etc etc from Final Fantasy IV, VI and VII.
 * This can be sword names, boss names, etc. But they should be one word (or
 * maybe two words conjoined if they're short-ish)."
 *
 * THE RULES each entry meets, checked by tests/thread-chain-names.test.ts: a
 * name from Final Fantasy IV, VI or VII; letters only; one word, a capital then
 * lower-case letters (`Kefka`), or two words joined, each with its capital
 * (`LunarWhale`); 3 to 10 characters; no two names sharing their first three
 * letters, in this pool or the Simpsons one (chain-name-pool.ts), because a
 * name Justin types must not be mistaken for another; nothing crude.
 *
 * Each comment names the game and what the name is there, so the list can be
 * checked. Where a name is in more than one of the three games, the comment
 * names one. Some comments give a different 1990s English spelling; not
 * every such spelling is noted. An independent check of every entry, from
 * memory, corrected twelve comments and removed Angermax (the same Limit
 * Break as Ungarmax) and Cockatrice (it starts with a crude word) before
 * release; a second check confirmed the corrections.
 *
 * Left out:
 * - a name already in the Simpsons pool: Cecil.
 * - a name sharing its first three letters with a Simpsons name: Barret
 *   (Bart), Shadow (Shary), Leo (Leon), Gilgamesh (Gil), Tonberry (Tony),
 *   Marlene (Marge), Jessie (Jessica), Luca and Lucrecia (Lucius), Carbuncle
 *   (Carl), Kirin (Kirk), Raiden (Rainier), Starlet (Stampy), Magitek
 *   (Maggie), Murasame (Murphy), Mindflayer (Mindy), Baron (Bart), Troia
 *   (Troy), Nikeah (Nick), Chaos (Chalmers), Quicksilver (Quimby).
 * - the second of two names sharing three letters with each other: Edge
 *   (Edgar), Ultima (Ultros), Shinra (Shiva), Palmer and Palidor (Palom),
 *   GoldSaucer and Golem (Golbez), Draco (Dragoon), Mideel (Midgar), Meteorain
 *   (Meteor), Shell (Shera), Mimett (Mime), Curiel (Cure), Sylkis (Sylph),
 *   Antidote (Antlion), Terrato (Terra), Stray (Strago), Tintinabar
 *   (TinyBronco), Corneo (Corel), Dynamite (Dyne), Seto (Setzer), DarkElf
 *   (Daryl).
 * - a name whose spelling differs between releases with no clear choice
 *   (Bismark or Bismarck, Sraphim or Seraph, Cactrot, Cactuer or Cactuar).
 * - a name not recalled with certainty (Silvera, Tomra, Kokkol, Calbrena).
 * - a name over 10 characters (BusterSword, CosmoCanyon, Barbariccia).
 * - a word that reads badly in a title (Death, Doom, Stop, Bomb).
 *
 * Appending a name is safe. Removing or renaming one is not, as for the
 * Simpsons pool: the parser reads a name in a session's title as the tool's
 * only when it is in a pool (session-name.ts).
 */
export const FINAL_FANTASY_CHAIN_NAMES: readonly string[] = [
  // ---- Final Fantasy IV ----
  'Kain', // FF IV, character: the Dragoon, Cecil's friend
  'Rosa', // FF IV, character: the White Mage
  'Rydia', // FF IV, character: the Summoner from Mist
  'Tellah', // FF IV, character: the old Sage
  'Edward', // FF IV, character: the Bard, prince of Damcyan
  'Yang', // FF IV, character: the Monk of Fabul
  'Palom', // FF IV, character: the Black Mage twin
  'Porom', // FF IV, character: the White Mage twin
  'Fusoya', // FF IV, character: FuSoYa, the Lunarian sage
  'Golbez', // FF IV, character: the armoured villain, Cecil's brother
  'Zemus', // FF IV, character: the Lunarian behind Golbez
  'Zeromus', // FF IV, boss: the final boss
  'Rubicante', // FF IV, boss: the Archfiend of Fire (Rubicant in 1991)
  'Cagnazzo', // FF IV, boss: the Archfiend of Water (Kainazzo in 1991)
  'Kluya', // FF IV, character: Cecil's Lunarian father
  'Anna', // FF IV, character: Tellah's daughter, Edward's love
  'Giott', // FF IV, character: the King of the Dwarves
  'Lugae', // FF IV, boss: Dr. Lugae, the scientist in the Tower of Babil
  'Baigan', // FF IV, boss: the captain of Baron's guard
  'Namingway', // FF IV, character: the rabbit who renames the party
  'Hummingway', // FF IV, character: the creatures who live on the moon
  'Mysidia', // FF IV, place: the village of mages
  'Damcyan', // FF IV, place: Edward's kingdom
  'Fabul', // FF IV, place: Yang's kingdom of monks
  'Eblan', // FF IV, place: Edge's kingdom of ninjas
  'Agart', // FF IV, place: the village whose well leads to the Underworld
  'Zot', // FF IV, place: the Tower of Zot
  'Babil', // FF IV, place: the Tower of Babil
  'Feymarch', // FF IV, place: the land of the summoned monsters
  'Hobs', // FF IV, place: Mt. Hobs
  'Ordeals', // FF IV, place: Mt. Ordeals, where Cecil becomes a Paladin
  'Mist', // FF IV, place: Rydia's village
  'LunarWhale', // FF IV, vehicle: the ship to the moon (Big Whale in 1991)
  'Enterprise', // FF IV, vehicle: Cid's airship
  'RedWings', // FF IV, vehicle: Baron's fleet of airships
  'Hovercraft', // FF IV, vehicle: crosses shallow water
  'Dragoon', // FF IV, job: Kain's class, the jumping lancer
  'Excalibur', // FF IV, weapon: Cecil's holy sword
  'Ragnarok', // FF VII, weapon: Cloud's sword, dropped by Proud Clod
  'Kotetsu', // FF IV, weapon: one of Edge's katanas
  'Adamant', // FF IV, item: the Adamant Armor, traded for the Pink Tail
  'PinkTail', // FF IV, item: dropped by the rare Pink Puff
  'Mythril', // FF IV, item: the metal, and the village that sells it
  'Crystal', // FF IV, item: the crystals the story is about
  'Asura', // FF IV, summon: the Queen of the summoned monsters
  'Leviathan', // FF IV, summon: the King of the summoned monsters
  'Bahamut', // FF IV, summon: the King of Dragons, on the moon
  'Odin', // FF IV, summon: the spirit of Baron's late king
  'Sylph', // FF IV, summon: from the Sylph Cave
  'Goblin', // FF IV, summon: one of Rydia's monster summons
  'Eidolon', // FF IV, summon: the name the DS (2008) and later English releases give summons
  'Antlion', // FF IV, boss: in the cave near Damcyan
  'Lamia', // FF IV, weapon: the Lamia Harp, one of Edward's harps
  'Sahagin', // FF IV, monster: the fish-men of the waterways
  'Chimera', // FF IV, monster: the three-headed beast
  'Chocobo', // FF IV, monster: the yellow riding bird (in all three games)

  // ---- Final Fantasy VI ----
  'Terra', // FF VI, character: the half-Esper heroine
  'Locke', // FF VI, character: the treasure hunter
  'Edgar', // FF VI, character: the King of Figaro
  'Sabin', // FF VI, character: Edgar's twin, the monk
  'Celes', // FF VI, character: the Rune Knight general
  'Cyan', // FF VI, character: the samurai of Doma
  'Gau', // FF VI, character: the wild boy of the Veldt
  'Setzer', // FF VI, character: the gambler with the airship
  'Strago', // FF VI, character: the Blue Mage of Thamasa
  'Relm', // FF VI, character: the painter, Strago's granddaughter
  'Mog', // FF VI, character: the dancing moogle
  'Umaro', // FF VI, character: the yeti of Narshe
  'Gogo', // FF VI, character: the mimic
  'Kefka', // FF VI, character: the clown villain
  'Gestahl', // FF VI, character: the Emperor
  'Banon', // FF VI, character: the leader of the Returners
  'Arvis', // FF VI, character: the old man of Narshe who shelters Terra
  'Maduin', // FF VI, character: Terra's Esper father
  'Daryl', // FF VI, character: Setzer's friend, the Falcon's owner (Darill in 1994)
  'Rachel', // FF VI, character: Locke's lost love
  'Owzer', // FF VI, character: the rich art collector of Jidoor
  'Siegfried', // FF VI, character: the self-styled greatest swordsman
  'Elayne', // FF VI, character: Cyan's wife
  'Owain', // FF VI, character: Cyan's son
  'Duncan', // FF VI, character: Sabin's martial arts master
  'Gungho', // FF VI, character: Strago's friend in Thamasa
  'Katarin', // FF VI, character: a young woman of Mobliz
  'Duane', // FF VI, character: Katarin's sweetheart
  'Ultros', // FF VI, boss: the octopus
  'Vargas', // FF VI, boss: Duncan's son, on Mt. Kolts
  'Whelk', // FF VI, boss: the first boss, in the Narshe mines
  'AtmaWeapon', // FF VI, boss: in the Floating Continent
  'Phunbaba', // FF VI, boss: attacks Mobliz (Humbaba in later releases)
  'Dadaluma', // FF VI, boss: at the top of Zozo
  'Wrexsoul', // FF VI, boss: inside Cyan's dream
  'Hidon', // FF VI, boss: at Ebot's Rock
  'ZoneEater', // FF VI, monster: swallows the party whole
  'Intangir', // FF VI, monster: the invisible one on the Triangle Island
  'Narshe', // FF VI, place: the mining town
  'Figaro', // FF VI, place: Edgar's castle that moves under the sand
  'Kohlingen', // FF VI, place: a town where Rachel lived
  'Zozo', // FF VI, place: the town of liars
  'Jidoor', // FF VI, place: the town of the rich
  'Thamasa', // FF VI, place: Strago and Relm's village
  'Albrook', // FF VI, place: the port town
  'Tzen', // FF VI, place: a town in the south
  'Mobliz', // FF VI, place: the village Terra protects
  'Vector', // FF VI, place: the Imperial capital
  'Doma', // FF VI, place: Cyan's castle
  'Veldt', // FF VI, place: Gau's plains
  'Kolts', // FF VI, place: Mt. Kolts
  'Lethe', // FF VI, place: the Lethe River
  'Ebot', // FF VI, place: Ebot's Rock
  'Crescent', // FF VI, place: Crescent Mountain
  'Opera', // FF VI, place: the Opera House
  'Colosseum', // FF VI, place: where items are wagered on fights
  'Blackjack', // FF VI, vehicle: Setzer's airship
  'Falcon', // FF VI, vehicle: Daryl's airship
  'Returner', // FF VI, group: the rebels against the Empire
  'Esper', // FF VI, summon: the magical beings
  'Tritoch', // FF VI, summon: the Esper frozen in Narshe
  'Siren', // FF VI, summon: an Esper
  'Unicorn', // FF VI, summon: an Esper
  'Fenrir', // FF VI, summon: an Esper
  'Phoenix', // FF VI, summon: an Esper that revives the party
  'Crusader', // FF VI, summon: an Esper
  'Phantom', // FF VI, summon: an Esper
  'Shoat', // FF VI, summon: an Esper (Catoblepas in later releases)
  'Ribbon', // FF VI, item: the relic that guards against status ailments
  'Genji', // FF VI, item: the Genji Glove
  'Offering', // FF VI, item: the relic that gives four attacks
  'Economizer', // FF VI, item: the relic that makes spells cost 1 MP
  'Illumina', // FF VI, weapon: one of the strongest swords
  'Moogle', // FF VI, monster: Mog's kind
  'Kupo', // FF VI, word: what Mog says
  'Merton', // FF VI, magic: a fire spell that hits everyone
  'Osmose', // FF VI, magic: drains MP
  'Pearl', // FF VI, magic: holy damage (Holy in later releases)
  'Rasp', // FF VI, magic: damages MP
  'Vanish', // FF VI, magic: makes the target invisible
  'Warp', // FF VI, magic: escapes a dungeon
  'Dispel', // FF VI, magic: removes good effects
  'Float', // FF VI, magic: lifts the party off the ground
  'Imp', // FF VI, magic: turns the target into an imp
  'AuraBolt', // FF VI, ability: one of Sabin's Blitzes
  'Suplex', // FF VI, ability: Sabin's Blitz, famously used on a train
  'Spiraler', // FF VI, ability: one of Sabin's Blitzes
  'Drill', // FF VI, ability: one of Edgar's Tools
  'Sketch', // FF VI, ability: Relm's command
  'Slots', // FF VII, ability: Cait Sith's Limit Break
  'Runic', // FF VI, ability: Celes's command
  'Lore', // FF VI, ability: Strago's command
  'Behemoth', // FF VI, monster: the great horned beast
  'Coeurl', // FF VII, monster: the whiskered cat
  'Megalixir', // FF VI, item: restores the whole party

  // ---- Final Fantasy VII ----
  'Cloud', // FF VII, character: the hero
  'Tifa', // FF VII, character: Cloud's childhood friend
  'Aerith', // FF VII, character: the flower girl, last of the Cetra (Aeris in 1997)
  'Yuffie', // FF VII, character: the ninja of Wutai
  'Vincent', // FF VII, character: the former Turk in the coffin
  'Nanaki', // FF VII, character: Red XIII's real name
  'Cid', // FF VII, character: Cid Highwind, the pilot (a Cid is in all three games)
  'CaitSith', // FF VII, character: the fortune-telling cat on a moogle
  'Sephiroth', // FF VII, character: the villain
  'Zack', // FF VII, character: the SOLDIER who saved Cloud
  'Rufus', // FF VII, character: the Shinra president's son
  'Reno', // FF VII, character: a Turk
  'Elena', // FF VII, character: a Turk
  'Tseng', // FF VII, character: the leader of the Turks
  'Heidegger', // FF VII, character: Shinra's head of security
  'Scarlet', // FF VII, character: Shinra's head of weapons
  'Hojo', // FF VII, character: Shinra's scientist
  'Reeve', // FF VII, character: Shinra's head of urban development
  'Dyne', // FF VII, character: Barret's old friend
  'Bugenhagen', // FF VII, character: the elder of Cosmo Canyon
  'Jenova', // FF VII, character: the being from the sky
  'Ifalna', // FF VII, character: Aerith's mother
  'Gast', // FF VII, character: Professor Gast, Aerith's father
  'Elmyra', // FF VII, character: Aerith's adoptive mother
  'Shera', // FF VII, character: Cid's assistant in Rocket Town
  'Dio', // FF VII, character: the owner of the Gold Saucer
  'Zangan', // FF VII, character: Tifa's martial arts master
  'Godo', // FF VII, character: Yuffie's father, the lord of Wutai
  'Johnny', // FF VII, character: Tifa's admirer from Sector 7
  'Biggs', // FF VII, character: an Avalanche member (also FF VI, as Vicks in 1994)
  'Wedge', // FF VII, character: an Avalanche member (also FF VI)
  'Midgar', // FF VII, place: the city of Shinra
  'Kalm', // FF VII, place: the first town outside Midgar
  'Junon', // FF VII, place: the harbour city with the cannon
  'Gongaga', // FF VII, place: Zack's home village
  'Nibelheim', // FF VII, place: Cloud and Tifa's home town
  'RocketTown', // FF VII, place: Cid's town
  'Wutai', // FF VII, place: Yuffie's home
  'Icicle', // FF VII, place: Icicle Inn, the snow village
  'Corel', // FF VII, place: Barret's home town
  'FortCondor', // FF VII, place: the fort on the giant condor
  'WallMarket', // FF VII, place: the market in Sector 6
  'Healin', // FF VII, place: the Healin Lodge
  'Gaea', // FF VII, place: Gaea's Cliff
  'Gelnika', // FF VII, place: the sunken Shinra plane
  'Highwind', // FF VII, vehicle: Cid's airship
  'TinyBronco', // FF VII, vehicle: Cid's small plane, used as a boat
  'Turks', // FF VII, group: Shinra's agents
  'Avalanche', // FF VII, group: the rebels against Shinra
  'Soldier', // FF VII, group: SOLDIER, Shinra's elite fighters
  'Cetra', // FF VII, group: the Ancients
  'Ancients', // FF VII, group: the Cetra
  'Mako', // FF VII, thing: the energy Shinra draws from the planet
  'Lifestream', // FF VII, thing: the flow of the planet's spirit energy
  'Materia', // FF VII, thing: the orbs that hold magic
  'Reunion', // FF VII, thing: the Jenova Reunion
  'Meteor', // FF VII, magic: the black magic Sephiroth summons
  'Holy', // FF VII, magic: the white magic that stops Meteor
  'Keystone', // FF VII, item: opens the Temple of the Ancients
  'Potion', // FF VII, item: restores HP (in all three games)
  'Ether', // FF VII, item: restores MP (in all three games)
  'Elixir', // FF VII, item: restores HP and MP (in all three games)
  'Tent', // FF VII, item: rests the party at a save point
  'Remedy', // FF VII, item: cures status ailments
  'Gysahl', // FF VII, item: Gysahl Greens, for chocobos
  'Pahsana', // FF VII, item: Pahsana Greens, for chocobos
  'Tantal', // FF VII, item: Tantal Greens, for chocobos
  'Omnislash', // FF VII, ability: Cloud's last Limit Break
  'Braver', // FF VII, ability: Cloud's first Limit Break
  'CrossSlash', // FF VII, ability: Cloud's Limit Break (Cross-slash)
  'Somersault', // FF VII, ability: Tifa's Limit Break
  'Waterkick', // FF VII, ability: Tifa's Limit Break
  'Ungarmax', // FF VII, ability: Barret's Limit Break
  'Landscaper', // FF VII, ability: Yuffie's Limit Break
  'SledFang', // FF VII, ability: Red XIII's Limit Break
  'Masamune', // FF VII, weapon: Sephiroth's long sword
  'Apocalypse', // FF VII, weapon: one of Cloud's swords
  'Organics', // FF VII, weapon: one of Cloud's swords
  'Buntline', // FF VII, weapon: one of Vincent's guns
  'Outsider', // FF VII, weapon: one of Vincent's guns
  'Ifrit', // FF VII, summon: the fire summon (in all three games)
  'Shiva', // FF VII, summon: the ice summon (in all three games)
  'Ramuh', // FF VII, summon: the lightning summon (in all three games)
  'Kujata', // FF VII, summon: the three-element bull
  'Hades', // FF VII, summon: the status-ailment summon
  'Typhon', // FF VI, boss: Ultros's sneezing companion (Chupon in 1994)
  'Alexander', // FF VII, summon: the holy fortress
  'Mime', // FF VII, materia: repeats the last action
  'Morph', // FF VII, materia: turns a defeated enemy into an item
  'Sense', // FF VII, materia: shows an enemy's HP
  'Steal', // FF VII, materia: takes an enemy's item
  'Counter', // FF VII, materia: support materia that counters with the paired command
  'Cover', // FF VII, materia: takes hits for weak allies
  'Revive', // FF VII, materia: holds Life and Life2
  'Restore', // FF VII, materia: holds Cure and Regen
  'Destruct', // FF VII, materia: holds DeBarrier and DeSpell
  'Underwater', // FF VII, materia: stops Emerald Weapon's timer
  'Fire', // FF VII, magic: the fire spell (in all three games)
  'Ice', // FF VII, magic: the ice spell
  'Bolt', // FF VII, magic: the lightning spell
  'Quake', // FF VII, magic: the earth spell
  'Bio', // FF VII, magic: the poison spell
  'Demi', // FF VII, magic: the gravity spell
  'Cure', // FF VII, magic: heals HP (in all three games)
  'Regen', // FF VII, magic: heals over time
  'Esuna', // FF VII, magic: cures status ailments
  'Haste', // FF VII, magic: speeds up an ally
  'Reflect', // FF VII, magic: bounces spells back
  'Break', // FF VII, magic: turns enemies to stone
  'Tornado', // FF VII, magic: a wind spell
  'Flare', // FF VI, magic: a powerful non-elemental spell
  'Comet', // FF VII, magic: hits enemies with comets
  'AirBuster', // FF VII, boss: Shinra's robot on the bridge in Sector 5
  'Aps', // FF VII, boss: the sewer monster
  'ProudClod', // FF VII, boss: Scarlet's giant robot
  'Zolom', // FF VII, monster: the Midgar Zolom, the great swamp snake
  'Emerald', // FF VII, boss: Emerald Weapon, under the sea
  'Diamond', // FF VII, boss: Diamond Weapon, which attacks Midgar
  'Sapphire', // FF VII, boss: Sapphire Weapon, at Junon
  'Malboro', // FF VII, monster: the bad-breath plant (in all three games)
];
