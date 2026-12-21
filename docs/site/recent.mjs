import { readFileSync } from 'node:fs';

const labels = {"en": "What you can do in Art Studio", "ru": "Что можно сделать в Art Studio", "es": "Qué puedes hacer en Art Studio", "fr": "Que faire avec Art Studio ?", "zh": "Art Studio 能做什么", "pt": "O que fazer no Art Studio"};
const workspaceStatus = {"en": "Library is a separate section. Manage engines in Settings → Engines; open the assistant from the top bar. Training, Scenarios, Plugins and Animations are announcement pages, not working tools.", "ru": "Библиотека — отдельный раздел. Движки доступны в настройках своего раздела, помощник — в верхней панели. Обучение, Сценарии, Плагины и Анимации пока показывают анонсы, а не рабочие инструменты.", "es": "La biblioteca es una sección independiente. Gestiona los motores en Ajustes → Motores y abre el asistente desde la barra superior. Entrenamiento, Escenarios, Complementos y Animaciones son páginas de anuncio, no herramientas operativas.", "fr": "La bibliothèque est une section distincte. Gérez les moteurs dans Paramètres → Moteurs et ouvrez l’assistant depuis la barre supérieure. Entraînement, Scénarios, Extensions et Animations sont des pages d’annonce, pas des outils actifs.", "zh": "图库是独立区段。在设置的引擎区段管理引擎，从顶部栏打开助手。训练、场景、插件和动画目前是公告页面，并非可用工具。", "pt": "A Biblioteca é uma seção separada. Gerencie motores em Configurações → Motores e abra o assistente pela barra superior. Treinamento, Cenários, Plugins e Animações são páginas de anúncio, não ferramentas ativas."};
const news = JSON.parse(readFileSync(new URL('../../frontend/src/data/news.json', import.meta.url), 'utf8'));

export function recentWork(lang, escape) {
  const [lead, ...chapters] = news;
  const prose = text => text.split(/\n\n/).map(block => '<p>' + escape(block)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>') + '</p>').join('');
  const cards = chapters.map(({ title, body }) =>
    '      <details class="tile"><summary style="cursor:pointer"><strong>' + escape(title[lang]) +
    '</strong></summary>' + prose(body[lang]) + '</details>',
  ).join('\n');
  return '  <section id="recent-work">\n    <h2>' + escape(labels[lang]) + '</h2>\n    <h3>' +
    escape(lead.title[lang]) + '</h3>' + prose(lead.body[lang]) + '<p class="note">' + escape(workspaceStatus[lang]) + '</p>' +
    '\n    <div class="bento" style="align-items:start">\n' + cards + '\n    </div>\n  </section>';
}
export function recentLabel(lang) { return labels[lang]; }
