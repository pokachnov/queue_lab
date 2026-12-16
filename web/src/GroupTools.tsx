import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Download, Link } from 'lucide-react';
import type { Group, Session, Membership } from './App';

export function Invite({ group }: { group: Group }) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('join', group.id);
  const [message, setMessage] = useState('');
  return <div className="invite">
    <strong>{group.name} · {group.subject}</strong>
    <QRCodeSVG value={url.href} size={288} marginSize={4} level="M" title="Приглашение в группу" />
    <p>Отсканируйте код, войдите в QueueLab и подайте заявку преподавателю.</p>
    <input aria-label="Ссылка на группу" readOnly value={url.href} onFocus={e => e.target.select()} />
    <button className="secondary" onClick={async () => {
      try { await navigator.clipboard.writeText(url.href); setMessage('Ссылка скопирована'); }
      catch { setMessage('Выделите и скопируйте ссылку из поля выше.'); }
    }}><Link size={16}/> Скопировать ссылку</button>
    {message && <small role="status">{message}</small>}
    {['localhost','127.0.0.1'].includes(url.hostname) && <small>Локальный адрес доступен только на этом компьютере. Для телефона откройте QR-код на публичном сайте.</small>}
  </div>;
}

const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' });
const labels = { booked: 'Записан', passed: 'Сдал', skipped: 'Пропуск', revision: 'На доработку', closed: 'Закрыто', available: 'Свободно' };

export function Gradebook({ group, sessions, members }: { group: Group; sessions: Session[]; members: Membership[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const exams = sessions.filter(s => s.group_id === group.id);
  const students = members.filter(m => m.group_id === group.id && m.status === 'active').sort((a,b) => a.name.localeCompare(b.name, 'ru'));
  const headers = ['Студент', ...exams.map(s => s.title + ' · ' + date.format(new Date(s.starts_at)))];
  const results = exams.map(s => {
    const byStudent = new Map<string,string[]>();
    for (const slot of s.slots) {
      if (!slot.student_id) continue;
      const items = byStudent.get(slot.student_id) ?? [];
      items.push(labels[slot.status] + (slot.feedback ? ' — ' + slot.feedback : ''));
      byStudent.set(slot.student_id, items);
    }
    return byStudent;
  });
  const rows = students.map(m => [m.name + ' · ' + m.email, ...results.map(col => col.get(m.student_id)?.join('; ') || '—')]);
  async function download() {
    setBusy(true);
    setError('');
    try {
      const { default: write } = await import('write-excel-file/browser');
      const cells = [headers, ...rows].map((row, index) => row.map(value => ({
        value, type: String, wrap: true, ...(index === 0 ? { fontWeight: 'bold' as const, backgroundColor: '#DCEBFF' } : {}),
      })));
      await write(cells, { sheet: 'Ведомость', columns: headers.map((_,i) => ({width:i ? 32 : 44})) })
        .toFile('Ведомость — ' + group.name + ' — ' + group.subject + '.xlsx');
    } catch { setError('Не удалось сформировать файл. Повторите попытку.'); }
    finally { setBusy(false); }
  }
  return <>
    <div className="grade-actions"><b>{group.name} · {group.subject}</b>
      <button className="secondary" disabled={busy || !rows.length} onClick={download}><Download size={16}/>Скачать Excel</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!rows.length ? <p>В группе пока нет студентов.</p> : <>
      <p className="muted">Студентов: {rows.length} · Защит: {exams.length} · Время по Москве. Прочерк означает, что записи нет.</p>
      <div className="grade-scroll"><table><thead><tr>{headers.map((h,i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row,i) => <tr key={students[i].student_id}>{row.map((v,j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
      </table></div>
    </>}
  </>;
}
