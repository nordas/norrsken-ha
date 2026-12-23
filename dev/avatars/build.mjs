/*
 * Makes the profile pictures: norrsken/app/public/avatars/*.svg and public/js/avatars.js (the list with its groups).
 *   npm i --prefix <dir> --ignore-scripts @iconify-json/fluent-emoji-flat @dicebear/core@9 @dicebear/collection@9
 *   node build.mjs <dir>
 * Sources and licences: public/avatars/LICENSE.txt
 */
import { createRequire } from 'module';
import { pathToFileURL, fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const dir = path.resolve(process.argv[2] || '.');
const r = createRequire(path.join(dir, 'x.js'));
const { createAvatar } = await import(pathToFileURL(r.resolve('@dicebear/core')));
const C = await import(pathToFileURL(r.resolve('@dicebear/collection')));
const F = r('@iconify-json/fluent-emoji-flat/icons.json');
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../norrsken/app/public');

const BG = [['#ff9a8b', '#ff5f8f'], ['#ffd36e', '#ff9f43'], ['#8ef0c0', '#22b593'], ['#8fd8ff', '#3f8cff'], ['#c3b1ff', '#7f63f0'], ['#ffb3de', '#e05cb0'],
  ['#d6f279', '#7cc243'], ['#9ff3f0', '#20a8b8'], ['#5b6b9a', '#27315a'], ['#7a5cc0', '#33206b']];
const FACES = [0, 1, 2, 3, 4, 5, 6, 7];

// figures from Fluent Emoji: name in the set, name in Swedish, background
const HEROES = `person-superhero Superhjälte 3|woman-superhero Superhjältinna 1|man-superhero Superhjälten 4|person-supervillain Superskurk 6|woman-supervillain Superskurkinna 2|man-supervillain Superskurken 5
ninja Ninja 1|person-mage Trollkarl 1|woman-mage Trollkvinna 2|man-mage Magiker 5|woman-fairy Fe 4|man-fairy Älvprins 1|woman-elf Alvflicka 5|man-elf Alv 1|woman-merpeople Sjöjungfru 1|man-merpeople Havskung 0
woman-genie Ande 1|man-genie Anden 5|princess Prinsessa 3|prince Prins 1|person-with-crown Kunglig 4|santa-claus Tomten 7|mrs-claus Tomtemor 2|baby-angel Ängel 3
astronaut Astronaut 9|woman-astronaut Rymdkvinna 5|detective Detektiv 1|woman-detective Kvinnlig_detektiv 4|guard Livvakt 3|pilot Pilot 1|firefighter Brandman 3|police-officer Polis 1|cook Kock 0|scientist Forskare 4|artist Konstnär 2|singer Sångare 1|woman-singer Sångerska 3|farmer Bonde 3|mechanic Mekaniker 1|student Student 0|judge Domare 1|cowboy-hat-face Cowboy 3|man-dancing Dansare 1|woman-dancing Danserska 7`;
const MONSTERS = `person-vampire Vampyr 6|woman-vampire Vampyrkvinna 2|man-vampire Greven 1|person-zombie Zombie 5|woman-zombie Zombiekvinna 4|man-zombie Zombien 1
ghost Spöke 9|alien Utomjording 4|alien-monster Rymdmonster 1|robot Robot 3|ogre Oni 1|goblin Tengu 3|troll Troll 1|skull Dödskalle 0|clown-face Clown 3|jack-o-lantern Pumpa 9|pile-of-poo Bajskorv 3|smiling-face-with-horns Djävul 1
dragon-face Drake 4|dragon Lång_drake 1|unicorn Enhörning 7|phoenix-bird Fenix 8|t-rex T-rex 1|sauropod Långhals 5|mammoth Mammut 3|snowman Snögubbe 3|teddy-bear Nalle 2|moai Stenansikte 1|nesting-dolls Ryska_dockor 7`;
const ANIMALS = `fox Räv 3|wolf Varg 4|bear Björn 3|polar-bear Isbjörn 3|panda Panda 0|koala Koala 1|tiger-face Tiger 7|lion Lejon 3|leopard Leopard 2|cat-face Katt 4|black-cat Svart_katt 1|grinning-cat Glad_katt 5|smiling-cat-with-heart-eyes Kär_katt 3|dog-face Hund 3|poodle Pudel 4|guide-dog Labrador 2
moose Älg 2|deer Ren 7|horse-face Häst 6|zebra Zebra 1|cow-face Ko 3|pig-face Gris 2|boar Vildsvin 1|ram Bagge 4|goat Get 6|llama Lama 5|giraffe Giraff 3|elephant Elefant 1|rhinoceros Noshörning 0|hippopotamus Flodhäst 1|gorilla Gorilla 6|orangutan Orangutang 2|monkey-face Apa 3|see-no-evil-monkey Blyg_apa 2
rabbit-face Kanin 4|hamster Hamster 3|mouse-face Mus 0|hedgehog Igelkott 2|beaver Bäver 3|otter Utter 7|sloth Sengångare 6|skunk Skunk 5|raccoon Tvättbjörn 1|badger Grävling 6|kangaroo Känguru 2|bat Fladdermus 1|chipmunk Ekorre 2
penguin Pingvin 3|owl Uggla 4|eagle Örn 3|parrot Papegoja 1|flamingo Flamingo 7|swan Svan 3|duck Anka 0|hatching-chick Kyckling 3|peacock Påfågel 1|rooster Tupp 7|dodo Dront 1
frog Groda 5|turtle Sköldpadda 1|crocodile Krokodil 1|snake Orm 4|lizard Ödla 5|shark Haj 7|dolphin Delfin 2|spouting-whale Val 5|octopus Bläckfisk 3|blowfish Blåsfisk 7|tropical-fish Tropisk_fisk 9|crab Krabba 7|lobster Hummer 3|squid Tioarmad_bläckfisk 7
butterfly Fjäril 2|honeybee Bi 3|lady-beetle Nyckelpiga 2|snail Snigel 6|spider Spindel 1`;
const FUN = `grinning-face-with-smiling-eyes Glad 3|smiling-face-with-sunglasses Cool 4|star-struck Stjärnögd 5|partying-face Kalas 7|nerd-face Nörd 0|zany-face Tokig 4|smiling-face-with-heart-eyes Kär 3|squinting-face-with-tongue Busig 2|disguised-face Förklädd 5|sleeping-face Sover 4|exploding-head Exploderar 3|face-with-monocle Monokel 6|cold-face Fryser 1|hot-face Varm 3
ice-hockey Ishockey 3|soccer-ball Fotboll 2|basketball Basket 3|tennis Tennis 4|skis Skidor 0|snowboarder Snowboard 1|racing-car Racerbil 1|motorcycle Motorcykel 3|trophy Pokal 4|video-game Spelkontroll 1|joystick Joystick 3|guitar Gitarr 3|drum Trumma 2|headphone Hörlurar 1|clapper-board Klappa 0|popcorn Popcorn 7|rocket Raket 9|flying-saucer Tefat 8|ringed-planet Planet 9|crown Krona 4|fire Eld 8|high-voltage Blixt 4|glowing-star Stjärna 4|rainbow Regnbåge 3|snowflake Snöflinga 8|pizza Pizza 2|doughnut Munk 7|hamburger Hamburgare 7|ice-cream Glass 5|strawberry Jordgubbe 2|cactus Kaktus 1|four-leaf-clover Fyrklöver 1`;

const files = {};
const wrap = (id, bg, inner) => {
  const [a, b] = BG[bg];
  files[id] = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100"><defs><linearGradient id="nb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="100" height="100" fill="url(#nb)"/>${inner}</svg>`;
};
function fluent(list, bust) {
  const ids = [];
  for (const e of list.split(/[|\n]/)) {
    const [n, sv, bg] = e.trim().split(' ');
    if (!sv) continue;
    const ic = F.icons[n];
    if (!ic) { console.log('saknas:', n); continue; }
    const big = bust && !/^(santa|mrs|baby|cowboy|man-dancing|woman-dancing)/.test(n) || /vampire|zombie/.test(n);
    const s = big ? 86 : 68, x = (100 - s) / 2, y = big ? 100 - s : x;
    wrap(n, +bg, `<svg x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 ${ic.width || F.width || 32} ${ic.height || F.height || 32}">${ic.body}</svg>`);
    ids.push([n, sv.replace(/_/g, ' ')]);
  }
  return ids;
}
function dice(style, prefix, label, seeds, opt = {}) {
  return seeds.map((sd, i) => {
    const svg = createAvatar(C[style], { seed: String(sd), ...opt }).toString().replace(/<metadata[\s\S]*?<\/metadata>/, '');
    const id = prefix + '-' + (i + 1);
    wrap(id, FACES[(i * 3) % FACES.length], svg.replace('<svg ', '<svg x="0" y="0" width="100" height="100" '));
    return [id, label + ' ' + (i + 1)];
  });
}
const nums = (n, skip = []) => { const a = []; for (let i = 0; a.length < n; i++) if (!skip.includes(i)) a.push('n' + i); return a; };
const SKIP = JSON.parse(process.env.SKIP || '{}');
const groups = [
  ['Seriefigurer', [...dice('adventurer', 'serie', 'Seriefigur', nums(40, SKIP.a)), ...dice('bigSmile', 'glad', 'Glad figur', nums(24, SKIP.b))]],
  ['Hjältar och sagor', fluent(HEROES, true)],
  ['Djur', fluent(ANIMALS)],
  ['Monster och rymden', fluent(MONSTERS)],
  ['Robotar', dice('bottts', 'robo', 'Robot', nums(20))],
  ['Manga i svartvitt', dice('lorelei', 'manga', 'Mangafigur', nums(20))],
  ['Kul och sport', fluent(FUN)],
];
const av = path.join(out, 'avatars');
fs.mkdirSync(av, { recursive: true });
for (const f of fs.readdirSync(av)) if (f.endsWith('.svg')) fs.unlinkSync(path.join(av, f));
let sum = 0;
for (const [id, s] of Object.entries(files)) { fs.writeFileSync(path.join(av, id + '.svg'), s); sum += s.length; }
fs.writeFileSync(path.join(out, 'js/avatars.js'), '/* Made by dev/avatars/build.mjs: the pictures a profile can have, by group ("id|name"). Licences: avatars/LICENSE.txt */\n(function () {\n  \'use strict\';\n  window.NS.AVATARS = [\n' +
  groups.map(([g, l]) => '    [' + JSON.stringify(g) + ', ' + JSON.stringify(l.map(x => x.join('|')).join(';')) + ']').join(',\n') + '\n  ];\n})();\n');
console.log(Object.keys(files).length, 'bilder,', Math.round(sum / 1024), 'kB,', groups.map(([g, l]) => g + ' ' + l.length).join(', '));
