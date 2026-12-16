import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const origin = 'http://queuelab.test';
const dist = new URL('../dist/', import.meta.url);
const group = {
  id: 'group',
  name: 'Учебная группа с длинным названием',
  subject: 'Алгоритмизация и программирование',
  teacher: 'Преподаватель',
  subject_id: 'subject',
};
const time = Date.now();
const date = (minutes) => new Date(time + minutes * 60_000).toISOString();
const session = {
  id: 'session',
  group_id: group.id,
  title: 'Защита лабораторной работы с длинным названием',
  starts_at: date(-20),
  ends_at: date(60),
  slots: [
    { position: 0, slot_id: 'past', status: 'available', starts_at: date(-20), ends_at: date(-10) },
    { position: 1, slot_id: 'booked', status: 'booked', starts_at: date(-10), ends_at: date(10), student: 'Александр Константинопольский' },
    { position: 2, slot_id: 'next', status: 'available', starts_at: date(10), ends_at: date(30) },
  ],
};

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function openApp(t, { width = 1440, role = 'student', signedIn = true, clock = false, members = [], initialSession = session, templates = [], invite = '' } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 810 } });
  const page = await context.newPage();
  if (clock) await page.clock.install();
  page.setDefaultTimeout(6000);
  const user = { id: role, name: 'Александр Константинопольский', role };
  const errors = [];
  const requests = [];
  let sessions = [structuredClone(initialSession)];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  if (signedIn) {
    await context.addInitScript((initialUser) => {
      if (sessionStorage.getItem('fixture-initialized')) return;
      sessionStorage.setItem('fixture-initialized', '1');
      localStorage.setItem('session', 'fixture');
      localStorage.setItem('user', JSON.stringify(initialUser));
    }, user);
  }
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const asset = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const target = new URL(asset, dist);
      if (!target.href.startsWith(dist.href)) return route.abort();
      return route.fulfill({ path: fileURLToPath(target) });
    }
    requests.push({ path: url.pathname, method: request.method(), body: request.postDataJSON() });
    switch (url.pathname) {
      case '/api/telegram': return route.fulfill({json:{enabled:false,linked:false}});
      case '/api/notifications': return route.fulfill({ json: { items: [] } });
      case '/api/auth/logout': return route.fulfill({ json: { ok: true } });
      case '/api/auth/login':
        if (request.postDataJSON().password === 'WrongPassword9!') {
          return route.fulfill({ status: 401, json: { error: 'Неверная почта или пароль' } });
        }
        return route.fulfill({ json: { user } });
      case '/api/me':
        return route.fulfill({ json: user });
      case '/api/discover/groups': return route.fulfill({json:{groups:[{...group,status:'available'},{...group,id:'other',status:'available'}]}});
      case '/api/groups/group/join':
      case '/api/sessions/session/edit':
      case '/api/sessions/session/cancel-session': return route.fulfill({json:{ok:true}});
      case '/api/groups':
        return route.fulfill({ json: { groups: [group] } });
      case '/api/sessions/templates': return route.fulfill({json:{templates}});
      case '/api/sessions':
        return route.fulfill({ json: { sessions } });
      case '/api/subjects':
        return route.fulfill({ json: { subjects: [{ id: group.subject_id, name: group.subject }] } });
      case '/api/admin/users':
        return route.fulfill({ json: { users: [{ ...user, email: 'admin@example.test' }] } });
      case '/api/groups/group/memberships':
        return route.fulfill({ json: { members } });
      case '/api/sessions/next/book':
        sessions[0].slots[2] = { ...sessions[0].slots[2], status: 'booked', student: user.name };
        return route.fulfill({ json: { ok: true } });
      case '/api/sessions/session/advance':
        sessions[0].slots[1].status = request.postDataJSON().action;
        return route.fulfill({ json: { ok: true } });
      default:
        errors.push('Unexpected API request: ' + url.pathname);
        return route.fulfill({ status: 404, json: {} });
    }
  });
  await page.goto(origin + invite);
  if (signedIn) await page.getByRole('heading', { name: session.title }).waitFor();
  return { page, requests };
}

for (const width of [320, 390, 768, 1440]) {
  test(`overview fits at ${width}px in both themes`, async (t) => {
    const { page } = await openApp(t, { width });
    const hasOverflow = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(await hasOverflow(), false);
    await page.getByRole('button', { name: 'Включить тёмную тему' }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await hasOverflow(), false);
  });
}

test('admin overview stays inside the viewport at layout breakpoints', async (t) => {
  const { page } = await openApp(t, { role: 'admin' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click();
  for (const width of [1920, 1280, 1101, 1100, 960, 851, 850, 601, 600, 480, 320]) {
    await page.setViewportSize({ width, height: 810 });
    const layout = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth;
      const boxes = ['.topbar', '.search', '.welcome .primary', '.stats', '.session', '.weekpanel'].map((selector) => {
        const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
        return { selector, left, right, width };
      });
      return { viewport, scrollWidth: document.documentElement.scrollWidth, boxes };
    });
    assert(layout.scrollWidth <= layout.viewport, `Page overflows at ${width}px`);
    for (const box of layout.boxes) {
      assert(box.width > 0 && box.left >= -1 && box.right <= layout.viewport + 1, `${box.selector} is clipped at ${width}px`);
    }
    const menu = width <= 600 ? '.mobilemenu' : '.sidebar';
    assert.equal(await page.locator(menu).isVisible(), true, `Navigation is missing at ${width}px`);
  }
});

test('sidebar icons keep the same coordinates while collapsed and expanded', async (t) => {
  const { page } = await openApp(t, { role: 'admin' });
  const positions = () => page.locator('.brand button svg,.workspace .avatar,.navitem svg').evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2];
    }),
  );
  const original = await positions();
  assert(original.every(([x]) => x === original[0][0]));
  await page.getByRole('button', { name: 'Свернуть меню' }).click();
  await page.waitForFunction(() => document.querySelector('.sidebar').offsetWidth === 76);
  assert.deepEqual(await positions(), original);
  await page.getByRole('button', { name: 'Развернуть меню' }).click();
  await page.waitForFunction(() => document.querySelector('.sidebar').offsetWidth === 248);
  assert.deepEqual(await positions(), original);
});

test('mobile search works and navigation closes the menu', async (t) => {
  const { page } = await openApp(t, { width: 390 });
  const search = page.getByRole('searchbox');
  await search.fill('несуществующее название');
  await page.getByText('Ничего не найдено', { exact: true }).waitFor();
  await search.clear();
  await page.getByRole('heading', { name: session.title }).waitFor();
  const menu = page.getByRole('button', { name: 'Меню', exact: true });
  await menu.click();
  await page.getByRole('button', { name: 'Мои группы', exact: true }).click();
  await page.getByRole('heading', { name: 'Мои группы', exact: true }).waitFor();
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
  await search.fill('Алгоритмизация');
  await page.getByText(group.name, { exact: false }).waitFor();
});

test('student can book only the future free slot', async (t) => {
  const { page, requests } = await openApp(t);
  await page.getByText('Время прошло', { exact: true }).waitFor();
  const booking = page.getByRole('button', { name: 'Записаться', exact: true });
  assert.equal(await booking.count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Сдал', exact: true }).count(), 0);
  await booking.click();
  await page.getByRole('status').getByText('Вы записаны на защиту').waitFor();
  await booking.waitFor({ state: 'detached' });
  assert(requests.some(({ method, path }) => method === 'POST' && path === '/api/sessions/next/book'));
});

test('teacher advances the current booking', async (t) => {
  const { page, requests } = await openApp(t, { role: 'teacher' });
  assert.equal(await page.getByRole('button', { name: 'Записаться', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Сдал', exact: true }).click();
  await page.getByText('Сдано', { exact: true }).waitFor();
  const advance = requests.find(({ path }) => path === '/api/sessions/session/advance');
  assert.deepEqual(advance?.body, { slot_id: 'booked', action: 'passed' });
});

test('admin can open subject management', async (t) => {
  const { page } = await openApp(t, { role: 'admin' });
  await page.getByRole('button', { name: 'Участники', exact: true }).click();
  await page.getByRole('button', { name: 'Добавить предмет' }).click();
  await page.getByRole('heading', { name: 'Новый предмет' }).waitFor();
});

for (const width of [320, 390, 820, 1024, 1440]) {
  test(`landing demo and registration at ${width}px`, async t => {
    const { page, requests } = await openApp(t, { signedIn: false, width });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.getByText('Попробовать демо').click();
    await page.getByText('Завершить первую защиту').click();
    await page.getByText('Время изменилось на 14:35').waitFor();
    await page.getByText('Пропустить отсутствующего').click();
    await page.getByText('Ваша очередь', { exact: true }).waitFor();
    await page.getByText('Повторить демо').click();
    await page.getByText('Все места заняты').click();
    await page.getByText(/сервис предлагает его/).waitFor();
    await page.getByText('Чем QueueLab отличается', { exact: false }).click();
    await page.getByRole('link', { name: 'ITMO.Queue' }).waitFor();
    await page.getByRole('button', { name: 'Создать аккаунт' }).first().click();
    await page.getByRole('heading', { name: 'Создать аккаунт' }).waitFor();
    await page.getByRole('button', { name: 'На главную' }).click();
    await page.getByRole('button', { name: 'Включить тёмную тему' }).click();
    await page.getByRole('button', { name: 'Включить светлую тему' }).waitFor();
    await page.getByRole('button', { name: 'Войти' }).waitFor();
    assert.equal(requests.length, 0);
  });
}

for (const width of [390, 1440]) {
  test(`home and Telegram link from dashboard at ${width}px`, async t => {
    const { page } = await openApp(t, { signedIn: true, width });
    const channel = page.getByRole('link', { name: 'Телеграм-канал QueueLab' });
    assert.equal(await channel.getAttribute('href'), 'https://t.me/queuelab_hse');
    if (width === 390) await page.locator('.mobilemenu').click();
    await page.getByRole('button', { name: 'На главную' }).click();
    await page.locator('.landing').waitFor();
    assert.equal(await channel.getAttribute('href'), 'https://t.me/queuelab_hse');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.getByRole('button', { name: 'В кабинет', exact: true }).click();
    await page.getByRole('heading', { name: session.title }).waitFor();
  });
}

test('login shows rejection, accepts retry, and supports logout', async (t) => {
  const { page, requests } = await openApp(t, { signedIn: false });
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'На главную' }).click();
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.locator('input[type=email]').fill('student@example.test');
  const password = page.locator('input[type=password]');
  const login = page.getByRole('button', { name: 'Войти', exact: true });
  await password.fill('short');
  await login.click();
  assert.equal(await password.evaluate((input) => input.validity.tooShort), true);
  assert.equal(requests.length, 0);
  await password.fill('WrongPassword9!');
  await login.click();
  await page.getByText('Неверная почта или пароль', { exact: true }).waitFor();
  await password.fill('QueueTestPass9!');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('heading', { name: session.title }).waitFor();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await page.getByRole('button', { name: 'Войти', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('token')), null);
});

test('theme survives a page reload', async (t) => {
  const { page } = await openApp(t);
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click();
  await page.waitForFunction(() => localStorage.getItem('theme') === 'dark');
  await page.reload();
  await page.getByRole('button', { name: 'Включить светлую тему' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
});

test('open schedule receives teacher changes without a reload', async (t) => {
  const { page } = await openApp(t, { clock: true });
  const updated = structuredClone(session);
  updated.slots[2].status = 'booked';
  updated.slots[2].student = 'Новый участник';
  await page.route('**/api/sessions', route => route.fulfill({ json: { sessions: [updated] } }));
  await page.clock.fastForward(15001);
  await page.getByText('Новый участник', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Записаться', exact: true }).count(), 0);
});

test('schedule moves an ended session to the read-only archive', async (t) => {
  const { page } = await openApp(t, { role: 'admin', clock: true });
  await page.getByRole('button', { name: 'Смотреть расписание' }).click();
  await page.getByRole('heading', { name: session.title }).waitFor();
  await page.clock.fastForward(61 * 60_000);
  await page.getByText('Пока нет защит', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Архив защит' }).click();
  await page.getByRole('heading', { name: session.title }).waitFor();
  assert.equal(await page.locator('.session button').count(), 0);
  await page.getByRole('button', { name: 'К текущим защитам' }).click();
  assert.equal(await page.locator('.session').count(), 0);
});

test('settings footer follows the content and reaches the bottom on tall screens', async (t) => {
  const { page } = await openApp(t);
  await page.getByRole('button', { name: 'Настройки', exact: true }).first().click();
  await page.locator('.settingspanel').waitFor();
  for (const height of [1040, 430]) {
    await page.setViewportSize({ width: 1400, height });
    const bounds = await page.evaluate(() => ({
      footer: document.querySelector('footer').getBoundingClientRect().toJSON(),
      panel: document.querySelector('.settingspanel').getBoundingClientRect().bottom,
      padding: parseFloat(getComputedStyle(document.querySelector('.content')).paddingBottom),
    }));
    assert(bounds.footer.top >= bounds.panel + 31);
    assert(Math.abs(bounds.footer.bottom - Math.max(height - bounds.padding, bounds.panel + 32 + bounds.footer.height)) <= 1);
  }
});

test('student can choose a group and reapply after rejection', async (t) => {
  const { page, requests } = await openApp(t);
  const catalog = ['active', 'pending', 'rejected', 'available', 'subject_taken'].map((status) => ({
    ...group, id: status, name: 'Группа ' + status, status,
  }));
  await page.route('**/api/discover/groups', route => route.fulfill({ json: { groups: catalog } }));
  let applications = 0;
  await page.route('**/api/groups/rejected/join', route => {
    assert.equal(route.request().method(), 'POST');
    applications++;
    catalog[2].status = 'pending';
    return route.fulfill({ json: { ok: true } });
  });
  const open = page.getByRole('button', { name: 'Вступить в группу', exact: true });
  await open.click();
  const rows = page.locator('.joinrow');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 5);
  for (const item of catalog) {
    assert.equal(await rows.filter({ hasText: item.name }).isEnabled(), ['available', 'rejected'].includes(item.status));
  }
  await rows.filter({ hasText: 'Подать повторно' }).click();
  await page.getByText('Заявка отправлена преподавателю', { exact: true }).waitFor();
  await open.click();
  const reapplied = rows.filter({ hasText: 'Группа rejected' });
  await reapplied.getByText('Заявка на рассмотрении').waitFor();
  assert.equal(await reapplied.isDisabled(), true);
  assert.equal(applications, 1);
});

test('student sees the nearest defence, updated time and transfer controls', async (t) => {
  const { page } = await openApp(t, { clock: true });
  const changed = structuredClone(session);
  changed.slots[2] = { ...changed.slots[2], status: 'booked', student_id: 'student', booked_for: date(20) };
  changed.slots.push({ slot_id: 'later', status: 'available', starts_at: date(35), ends_at: date(50) });
  await page.route('**/api/sessions', route => route.fulfill({ json: { sessions: [changed] } }));
  await page.clock.fastForward(15001);
  await page.getByRole('heading', { name: 'Моя ближайшая защита' }).waitFor();
  await page.getByText(/Перед вами: 1/).waitFor();
  await page.getByText(/Было .* → стало/).waitFor();
  await page.getByRole('button', { name: 'Отменить запись' }).waitFor();
  await page.route('**/api/sessions/later/move', route => {
    assert.equal(route.request().postDataJSON().from, 'next');
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole('button', { name: 'Перенести сюда' }).click();
  await page.getByRole('status').getByText('Запись перенесена').waitFor();
});

test('teacher sends a revision comment and opens requests from groups', async (t) => {
  const { page, requests } = await openApp(t, { role: 'teacher' });
  await page.getByRole('button', { name: 'На доработку' }).click();
  await page.getByLabel('Что исправить').fill('Исправьте расчёт');
  await page.getByRole('button', { name: 'Сохранить результат' }).click();
  await page.getByRole('status').getByText('Результат сохранён').waitFor();
  assert.equal(requests.find(r => r.path.endsWith('/advance')).body.comment, 'Исправьте расчёт');
  await page.getByRole('button', { name: 'Мои группы', exact: true }).click();
  await page.getByRole('button', { name: /Заявки на вступление/ }).click();
  await page.getByRole('heading', { name: 'Заявки на вступление' }).waitFor();
});

for (const role of ['admin', 'teacher', 'student']) {
  test(`group roster visibility for ${role}`, async (t) => {
    const members = [
      { student_id: 'enrolled', name: 'Ольга Иванова', status: 'active' },
      { student_id: 'applicant', name: 'Новая заявка', status: 'pending' },
    ];
    const { page } = await openApp(t, { role, members });
    await page.getByRole('button', { name: 'Мои группы', exact: true }).click();
    const button = page.getByRole('button', { name: 'Состав групп' });
    if (role === 'student') {
      assert.equal(await button.count(), 0);
      return;
    }
    await button.click();
    await page.getByRole('heading', { name: 'Состав групп' }).waitFor();
    const roster = page.locator('.roster');
    await roster.locator('summary').click();
    await roster.getByText('Ольга Иванова').waitFor();
    assert.equal(await roster.getByText('Новая заявка').count(), 0);
  });
}

for (const role of ['admin', 'teacher', 'student']) {
  test(`projector access and public queue for ${role}`, async t => {
    const { page } = await openApp(t, { role, clock: true });
    const launch = page.getByRole('button', { name: 'Режим проектора' });
    if (role === 'student') {
      assert.equal(await launch.count(), 0);
      return;
    }
    await launch.click();
    await page.getByText('Запись №2', { exact: true }).waitFor();
    const updated = structuredClone(session);
    updated.slots[2].status = 'booked';
    updated.slots[2].student = 'Личное имя';
    await page.route('**/api/sessions', r => r.fulfill({ json: { sessions: [updated] } }));
    await page.clock.fastForward(15001);
    await page.getByText('Запись №3', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /Личное имя|Константинопольский/);
    await page.getByRole('button', { name: 'Выйти из проектора' }).click();
    await launch.waitFor();
  });
}

test('new queue notification opens the schedule and marks the item read', async t => {
  const { page } = await openApp(t, { clock: true });
  let read = false;
  await page.route('**/api/notifications', route => {
    if (route.request().method() === 'POST') {
      assert.equal(route.request().postDataJSON().key, 'queue-example');
      read = true;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { items: [{ key: 'queue-example', kind: 'queue',
      destination: 'schedule', message: 'Перед вами один человек', read }] } });
  });
  await page.clock.fastForward(15001);
  await page.getByRole('button', {name:'Уведомления, непрочитанных: 1'}).click();
  const panel = page.getByRole('dialog', {name:'Уведомления'});
  await panel.getByRole('button', {name:/Перед вами один человек/}).click();
  await page.getByRole('button', {name:'Уведомления, непрочитанных: 0'}).waitFor();
  assert.equal(read, true);
});

test('Telegram settings issue a private bot link', async t => {
  const {page} = await openApp(t,{clock:true});
  await page.route('**/api/telegram',route=>route.fulfill({json:route.request().method()==='POST'
    ? {url:'https://t.me/queue_lab_hse_bot?start=test'} : {enabled:true,linked:false}}));
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Подключить Telegram'}).click();
  assert.equal(await page.getByRole('link',{name:'Открыть Telegram'}).getAttribute('href'),
    'https://t.me/queue_lab_hse_bot?start=test');
  await page.getByRole('timer').waitFor();
  await page.clock.fastForward(600100);
  await page.getByText(/Срок действия ссылки истёк/).waitFor();
  assert.equal(await page.getByRole('link',{name:'Открыть Telegram'}).count(),0);
  await page.getByRole('button',{name:'Обновить ссылку'}).click();
  await page.getByRole('link',{name:'Открыть Telegram'}).waitFor();
});

for (const role of ['student','teacher','admin']) {
  test(`Telegram preferences sync for ${role}`, async t => {
    const width = role === 'student' ? 390 : 1440;
    const {page} = await openApp(t,{role,width,clock:true});
    const kinds = role === 'student' ? ['today','published','queue','offer','shift','revision','result','decision'] : ['today','requests','queue','summary'];
    let linked = false;
    let muted = ['queue'];
    await page.route('**/api/telegram',route=>{
      const req = route.request();
      if(req.method()==='POST') return route.fulfill({json:{url:'https://t.me/queue_lab_hse_bot?start=test',expires_in:600}});
      if(req.method()==='PATCH') {
        const {kind,enabled}=req.postDataJSON();
        muted=enabled?muted.filter(k=>k!==kind):[...muted,kind];
      }
      if(req.method()==='DELETE') linked=false;
      return route.fulfill({json:{enabled:true,linked,kinds,muted}});
    });
    if(width<600) await page.locator('.mobilemenu').click();
    await page.getByRole('button',{name:'Настройки',exact:true}).click();
    await page.getByRole('button',{name:'Подключить Telegram'}).click();
    await page.getByRole('timer').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    linked=true;
    await page.clock.fastForward(3500);
    await page.getByText('Telegram подключён').waitFor();
    assert.equal(await page.getByRole('switch').count(),kinds.length);
    const queue=page.getByRole('switch',{name:'Очередь'});
    assert.equal(await queue.getAttribute('aria-checked'),'false');
    await queue.click();
    await page.getByText('Настройки сохранены').waitFor();
    assert.deepEqual(muted,[]);
    assert.equal(await queue.getAttribute('aria-checked'),'true');
    muted=['queue'];
    await page.clock.fastForward(11000);
    await page.getByRole('switch',{name:'Очередь',checked:false}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.getByText('Отключить Telegram',{exact:true}).click();
    await page.getByText('Да, отключить').click();
    await page.getByRole('button',{name:'Подключить Telegram'}).waitFor();
  });
}

for (const width of [390, 1440]) {
  test(`create streams with preview at ${width}px`, async t => {
    const { page, requests } = await openApp(t, { width, role: 'teacher' });
    await page.getByRole('button', { name: 'Создать защиту', exact: true }).first().click();
    const form = page.locator('.modalform');
    await form.getByLabel('Группа').selectOption('group');
    await form.getByLabel('Название защиты').fill('Экзамен');
    await form.getByLabel('Тип защиты').selectOption('streams');
    await form.getByLabel('Начало').fill('2035-05-10T11:30');
    await form.getByLabel('Окончание').fill('14:31');
    await form.getByLabel('Интервал').fill('30');
    await form.getByLabel('Человек в потоке').fill('7');
    const submit = form.getByText('Создать расписание');
    assert.equal(await submit.isDisabled(), true);
    await form.getByLabel('Окончание').fill('14:30');
    await form.getByText(/Потоков: 6 · Мест всего: 42/).waitFor();
    assert.equal(await form.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await submit.click();
    await page.getByText('Расписание создано').waitFor();
    const payload = requests.find(r => r.path === '/api/sessions' && r.method === 'POST').body;
    assert.equal(payload.stream_capacity, 7);
    assert.equal(payload.slot_minutes, 30);
    assert.equal(payload.ends_at, '2035-05-10T11:30:00.000Z');
  });

  test(`one action per interval at ${width}px`, async t => {
    const slots = Array.from({ length: 42 }, (_, i) => ({
      position: i, slot_id: String(i), status: 'available',
      starts_at: date(10 + 30 * Math.floor(i / 7)), ends_at: date(40 + 30 * Math.floor(i / 7)),
    }));
    Object.assign(slots[0], { status: 'booked', student_id: 'student', student: 'Я' });
    const { page } = await openApp(t, { width, initialSession: { ...session, stream_capacity: 7, starts_at: date(10), ends_at: date(190), slots } });
    assert.equal(await page.locator('.stream').count(), 6);
    assert.equal(await page.getByText('Перенести сюда').count(), 5);
    assert.equal(await page.getByText('Отменить запись').count(), 1);
    assert.equal(await page.getByText('Записаться', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  });
}

test('edit one future session and confirm cancellation explicitly', async t => {
  const { page, requests } = await openApp(t, {role:'teacher', initialSession:{...session,starts_at:date(60),ends_at:date(140)}});
  await page.getByRole('button',{name:'Изменить',exact:true}).click();
  assert.equal(await page.getByLabel('Тип защиты').isDisabled(), true);
  await page.getByLabel('Название защиты').fill('Новый экзамен');
  await page.getByText('Сохранить изменения').click();
  await page.getByText('Защита изменена').waitFor();
  assert.equal(requests.find(r=>r.path.endsWith('/edit')).body.title,'Новый экзамен');
  await page.getByText('Отменить защиту',{exact:true}).click();
  assert.equal(requests.some(r=>r.path.endsWith('/cancel-session')),false);
  await page.getByText('Да, отменить защиту').click();
  await page.getByText('Защита отменена').waitFor();
});

test('create a recurring stream from a named template', async t => {
  const settings = {...session,starts_at:'2035-05-10T08:30:00Z', ends_at:'2035-05-10T11:30:00Z',slot_minutes:30,stream_capacity:7,repeat:3,weeks:2};
  const {page,requests}=await openApp(t,{role:'admin',templates:[{id:'exam',name:'Экзамен',settings}]});
  await page.getByRole('button',{name:'Создать защиту',exact:true}).first().click();
  await page.getByLabel('Шаблон',{exact:true}).selectOption('exam');
  await page.getByText(/Потоков: 6/).waitFor();
  await page.getByLabel('Сохранить как шаблон').fill('Экзамен 2');
  await page.getByText('Создать расписание').click();
  await page.getByText('Создано занятий: 3').waitFor();
  const payload=requests.find(r=>r.path==='/api/sessions' && r.method==='POST').body;
  assert.equal(payload.weeks,2);
  assert.equal(payload.template,'Экзамен 2');
});

test('invitation opens only the selected group after sign in',async t=>{
  const {page,requests}=await openApp(t,{signedIn:false,invite:'/?join=group'});
  await page.locator('input[type=email]').fill('student@example.test');
  await page.locator('input[type=password]').fill('QueueTestPass9!');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.locator('.joinrow').first().waitFor();
  assert.equal(await page.locator('.joinrow').count(),1);
  assert.equal(requests.some(r=>r.path.endsWith('/join')),false);
  await page.locator('.joinrow').click();
  await page.getByText('Заявка отправлена преподавателю').waitFor();
});

for (const width of [390,1440]) {
  test(`gradebook download and group QR at ${width}px`,async t=>{
    const members=[{student_id:'s',name:'Иван',email:'i@example.test',status:'active'}];
    const initialSession={...session,slots:[{...session.slots[1],student_id:'s',status:'revision',feedback:'Проверить вывод'}]};
    const {page}=await openApp(t,{width,role:'teacher',members,initialSession});
    if(width===390) await page.locator('.mobilemenu').click();
    await page.getByRole('button',{name:'Мои группы',exact:true}).click();
    await page.getByText('QR-код',{exact:true}).click();
    assert.equal(await page.getByLabel('Ссылка на группу').inputValue(),origin+'/?join=group');
    await page.locator('.invite > svg').waitFor();
    await page.locator('.modalhead button').click();
    await page.getByText('Ведомость',{exact:true}).click();
    await page.locator('td').filter({hasText:'Проверить вывод'}).waitFor();
    assert.equal(await page.locator('.grade-modal').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    const download=page.waitForEvent('download',{timeout:6000});
    await page.getByText('Скачать Excel').click();
    const file=await download;
    assert.match(file.suggestedFilename(),/\.xlsx$/);
    assert.equal((await readFile(await file.path())).subarray(0,2).toString(),'PK');
  });
}
