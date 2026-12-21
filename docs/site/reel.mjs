const labels = {
  ru: ['Генерация', 'Пауза', 'Продолжить', 'Шаг', 'Готово', 'Создание'],
  en: ['Generating', 'Pause', 'Play', 'Step', 'Ready', 'Create'],
  es: ['Generando', 'Pausa', 'Continuar', 'Paso', 'Listo', 'Crear'],
  fr: ['Génération', 'Pause', 'Reprendre', 'Étape', 'Terminé', 'Créer'],
  pt: ['A gerar', 'Pausa', 'Continuar', 'Passo', 'Pronto', 'Criar'],
  zh: ['生成中', '暂停', '播放', '步', '已完成', '创作'],
};

const prompts = {
  "ru": [
    "шагов",
    "Рыжеволосая дама в чёрном атласе с бокалом вина. Алый бархат, золото, закатный свет.",
    "Маслкар на краю обрыва. Погоня, низкое солнце и крутой поворот.",
    "Девушка кружится на залитом солнцем базаре. Соломенная шляпа, летящее платье.",
    "Воительница с розовыми волосами и огромным мечом. Аниме, резкие неоновые штрихи.",
    "Портрет с алым ара. Зелёные глаза, веснушки и золотая вышивка.",
    "Воительница с алым поясом и двумя обезьянками. Ветер развевает чёрные волосы.",
    "Рыцарь на утёсе над городом. Сияющие доспехи, эпическое фэнтези.",
    "Крупный план. Тёмные локоны, золото серёг, синий бархат и мягкий свет из окна.",
    "Кузнец-полуорк в подземной кузнице. Руны на могучих руках, косы в бороде.",
    "Молодой кузнец бьёт молотом по раскалённой стали. Жар горна, капли пота и искры."
  ],
  "en": [
    "steps",
    "A redhead in black satin with a glass of wine. Crimson velvet, gold and sunset light.",
    "A muscle car on a cliff edge. A high-speed chase, low sun and a sharp turn.",
    "A woman twirls through a sunlit bazaar. A straw hat and a flowing summer dress.",
    "A pink-haired warrior with a giant sword. Anime, sharp strokes of neon.",
    "Portrait with a scarlet macaw. Green eyes, freckles and gold embroidery.",
    "A warrior in a scarlet sash with two monkeys. Black hair flowing in the wind.",
    "An armoured knight on a cliff above the city. Epic fantasy, gleaming metal.",
    "Close-up portrait. Dark curls, gold earrings, blue velvet and soft window light.",
    "A half-orc smith in an underground forge. Runic tattoos and a braided beard.",
    "A young smith strikes hot steel. Furnace heat, beads of sweat and flying sparks."
  ],
  "es": [
    "pasos",
    "Una pelirroja de satén negro con una copa de vino. Terciopelo rojo, oro y luz del ocaso.",
    "Un muscle car al borde del precipicio. Persecución, sol bajo y curva cerrada.",
    "Una mujer gira en un bazar al sol. Sombrero de paja y vestido de verano al viento.",
    "Guerrera de pelo rosa con una espada enorme. Anime, trazos de neón.",
    "Retrato con guacamayo rojo. Ojos verdes, pecas y bordados dorados.",
    "Guerrera con faja roja y dos monos. Pelo negro al viento.",
    "Un caballero en un risco sobre la ciudad. Armadura brillante, fantasía épica.",
    "Primer plano. Rizos oscuros, pendientes de oro, terciopelo azul y luz suave de ventana.",
    "Un herrero semiorco en una fragua subterránea. Tatuajes rúnicos y barba trenzada.",
    "Un joven herrero golpea el acero al rojo vivo. Calor, gotas de sudor y chispas."
  ],
  "fr": [
    "étapes",
    "Une femme rousse en satin noir, un verre de vin à la main. Velours rouge, or et soleil couchant.",
    "Une muscle car au bord du vide. Course-poursuite, soleil rasant et virage serré.",
    "Une femme virevolte dans un bazar ensoleillé. Chapeau de paille et robe légère.",
    "Guerrière aux cheveux roses, épée géante. Style anime, traits de néon.",
    "Portrait avec un ara rouge. Yeux verts, taches de rousseur et broderies dorées.",
    "Guerrière à la ceinture rouge et deux singes. Cheveux noirs au vent.",
    "Un chevalier surplombe la ville. Armure étincelante, fantasy épique.",
    "Gros plan. Boucles brunes, bijoux en or, velours bleu et lumière douce de la fenêtre.",
    "Un forgeron demi-orque dans une forge souterraine. Tatouages runiques et barbe tressée.",
    "Un jeune forgeron frappe le métal incandescent. Chaleur, perles de sueur et étincelles."
  ],
  "pt": [
    "passos",
    "Uma ruiva de cetim preto com um copo de vinho. Veludo vermelho, ouro e luz do pôr do sol.",
    "Um muscle car à beira do abismo. Perseguição, sol baixo e uma curva apertada.",
    "Uma mulher rodopia num bazar ao sol. Chapéu de palha e vestido leve de verão.",
    "Guerreira de cabelo rosa com uma espada enorme. Anime, traços de néon.",
    "Retrato com arara vermelha. Olhos verdes, sardas e bordados dourados.",
    "Guerreira com faixa vermelha e dois macacos. Cabelo negro ao vento.",
    "Um cavaleiro no penhasco acima da cidade. Armadura brilhante, fantasia épica.",
    "Grande plano. Caracóis escuros, brincos de ouro, veludo azul e luz suave da janela.",
    "Um ferreiro meio-orc numa forja subterrânea. Tatuagens rúnicas e barba entrançada.",
    "Um jovem ferreiro martela o aço em brasa. Calor, gotas de suor e faíscas."
  ],
  "zh": [
    "步",
    "红发女子身着黑色缎面长裙，手持酒杯。绯红丝绒、鎏金与落日余晖。",
    "肌肉车在悬崖边疾驰。追逐场面，斜阳下的急转弯。",
    "女子在阳光下的集市旋转，草帽与飘逸的夏裙。",
    "粉发女战士挥舞巨剑。动漫风格，凌厉的霓虹线条。",
    "与绯红金刚鹦鹉的合影。绿眼睛、雀斑和金色刺绣。",
    "系着红腰带的女战士和两只猴子，黑发随风飞舞。",
    "骑士站在悬崖上俯瞰城市。闪亮的盔甲，史诗奇幻风。",
    "人像特写。深色卷发、金耳环、蓝丝绒与柔和的窗光。",
    "地下锻造坊的半兽人铁匠，粗壮双臂上布满符文刺青，胡须编成辫子。",
    "年轻铁匠挥锤击打烧红的钢铁。热浪翻滚，汗珠与火花飞溅。"
  ]
};

export function showreel(lang, escape) {
  const [unit, ...texts] = prompts[lang];
  const scenes = [0,1,2,8,3,4,6,7,9,5].map(id => ({prompt:texts[id],id}));
  const [busy, pause, play, step, done, title] = labels[lang];
  const first = scenes[0];
  return `<div class="reel" role="region" aria-label="${title}" data-done="${done}" data-busy="${busy}" data-step="${step}">
    <div class="reel-bar">
      <strong><img src="favicon.png" width="22" height="22" alt="">Art Studio</strong>
      <span class="reel-status">${done}</span>
      <div><span class="reel-index">01 / ${scenes.length}</span>
        <button type="button" class="reel-play" data-play="${play}" data-pause="${pause}" aria-label="${play}" hidden></button>
      </div>
    </div>
    <div class="reel-body">
      <div class="reel-strip">${scenes.map(({id,prompt}, i) =>
        `<a href="reel/${id}.webp" data-id="${id}" data-prompt="${escape(prompt)}" aria-current="${!i}"><img src="reel/${id}-thumb.webp" alt="${escape(prompt)}" width="112" height="64"></a>`).join('')}
      </div>
      <div class="reel-stage">
        <img class="reel-art" width="1344" height="768" fetchpriority="high" src="reel/${first.id}.webp" alt="${escape(first.prompt)}">
        <div class="reel-track"><div></div></div>
      </div>
    </div>
    <div class="reel-editor">
      <div class="reel-text">${escape(first.prompt)}</div>
      <div class="reel-controls"><span>Krea 2 Turbo</span><span>1344 × 768</span><span>12 ${unit}</span>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="m10 3 2.6 8L20 14l-7.4 2.5L10 23l-2.5-6.5L1 14l6.5-3zM19 1v8m-4-4h8"/></svg>
      </div>
    </div>
  </div>
  <script src="site/reel.js" defer></script>`;
}
