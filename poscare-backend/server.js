const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const xlsx = require('xlsx');

const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const DB_FILE = path.join(__dirname, 'db.json');
const sessions = new Map();

// Initialiser la base de données locale complète (db.json)
function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initialData = {
      users: [],
      partners: [
        { id: 1, name: 'Atlas Payments' },
        { id: 2, name: 'CMI / Banques' }
      ],
      problem_list: [
        { id: 1, label: 'Écran cassé / Tactile HS' },
        { id: 2, label: 'Lecteur carte puce défectueux' },
        { id: 3, label: 'Problème batterie / Charge' },
        { id: 4, label: 'Imprimante thermique bloquée' },
        { id: 5, label: 'Erreur système / Tamper' }
      ],
      part_list: [
        { id: 1, name: 'Écran LCD Feitian F20', price: 450 },
        { id: 2, name: 'Batterie Li-ion 2600mAh', price: 180 },
        { id: 3, name: 'Lecteur SmartCard', price: 220 },
        { id: 4, name: 'Module Imprimante', price: 300 },
        { id: 5, name: 'Carte Mère F20', price: 850 },
        { id: 6, name: 'Clavier Numérique', price: 150 },
        { id: 7, name: 'Connecteur USB-C', price: 120 }
      ],
      terminals: [],
      repair_requests: [],
      repairs: [],
      status_history: [],
      parts_used: [],
      notifications: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
    return initialData;
  }
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  ['users', 'partners', 'problem_list', 'part_list', 'terminals', 'repair_requests', 'repairs', 'status_history', 'parts_used', 'notifications'].forEach(key => {
    if (!Array.isArray(data[key])) data[key] = [];
  });
  return data;
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

const VALID_ROLES = ['Partner', 'Reception', 'Technician', 'Manager'];
const VALID_STATUSES = [
  'Submitted', 'Received', 'Diagnosing', 'Awaiting approval', 'Repairing',
  'QC check', 'No fault / scrap', 'Ready to ship', 'Shipped', 'Closed'
];

function isPartnerRequest(req) {
  return req.user && normalizedRole(req.user.role) === 'partner';
}

function partnerOwns(req, partnerId) {
  return !isPartnerRequest(req) || String(req.user.partner_id) === String(partnerId);
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, user.id);
  return token;
}

function getPublicUser(user, db) {
  const partner = db.partners.find(p => p.id === user.partner_id);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    partner_id: user.partner_id,
    partner_name: partner ? partner.name : null,
    access_token: createSession(user)
  };
}

function isUnderWarranty(terminal) {
  return Boolean(terminal && terminal.warranty_end_date &&
    new Date(terminal.warranty_end_date) >= new Date(new Date().toISOString().slice(0, 10)));
}

function warrantyDaysRemaining(terminal) {
  if (!terminal || !terminal.warranty_end_date) return null;
  const expiry = new Date(`${terminal.warranty_end_date}T00:00:00Z`);
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.ceil((expiry - today) / 86400000);
}

function addNotification(db, role, repair, partnerId, title, message) {
  const partner = role === 'Partner'
    ? db.partners.find(entry => String(entry.id) === String(partnerId))
    : null;
  db.notifications.push({
    id: `NOT-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    role,
    target_role: role,
    partner_id: role === 'Partner' ? partnerId : null,
    target_partner_id: role === 'Partner' ? partnerId : null,
    target_partner_name: partner ? partner.name : null,
    repair_id: repair.id,
    serial_number: repair.serial_number,
    title,
    message,
    read: false,
    is_read: false,
    created_at: new Date().toISOString()
  });
}

function normalizedRole(role) {
  return String(role || '').trim().toLowerCase();
}

function notificationRole(notification) {
  return normalizedRole(notification.target_role || notification.role);
}

function notificationIsUnread(notification) {
  return !(notification.is_read === true || notification.read === true);
}

function notificationTargetsPartner(notification, partner) {
  const targetId = notification.target_partner_id ?? notification.partner_id;
  const targetName = notification.target_partner_name ?? notification.partner_name;
  if ((targetId === null || targetId === undefined || String(targetId).trim() === '') &&
      (typeof targetName !== 'string' || targetName.trim() === '')) {
    return true;
  }
  if (targetId !== null && targetId !== undefined && String(targetId).trim() !== '') {
    return String(targetId) === String(partner.id);
  }
  return normalizedRole(targetName) === normalizedRole(partner.name);
}

function notifyRepairStatus(db, repair, terminal, oldStatus, newStatus, actorName) {
  const partner = db.partners.find(entry => String(entry.id) === String(terminal.partner_id));
  const partnerName = partner ? partner.name : 'Partenaire';
  const serial = repair.serial_number;
  if (newStatus === 'Received') {
    addNotification(db, 'Technician', repair, null, 'Terminal reçu à l’atelier', `TPE ${serial} reçu à l’atelier, prêt pour diagnostic.`);
  }
  if (newStatus === 'Awaiting approval') {
    const total = Number(repair.quote && repair.quote.total || 0).toFixed(2);
    addNotification(db, 'Partner', repair, terminal.partner_id, 'Validation du devis requise', `Devis en attente de votre validation pour le terminal ${serial} — Total : ${total} DH.`);
    addNotification(db, 'Manager', repair, null, 'Devis transmis au partenaire', `Le devis hors garantie pour ${serial} a été transmis au partenaire propriétaire pour validation — Total : ${total} DH.`);
  }
  if (newStatus === 'Repairing' && oldStatus === 'Awaiting approval') {
    addNotification(db, 'Technician', repair, null, 'Devis approuvé', `Devis approuvé pour ${serial}, réparation autorisée.`);
  }
  if (newStatus === 'Ready to ship' && oldStatus === 'QC check') {
    addNotification(db, 'Reception', repair, null, 'Terminal prêt à expédier', `TPE ${serial} prêt pour expédition.`);
    addNotification(db, 'Manager', repair, null, 'Terminal prêt à expédier', `TPE ${serial} prêt pour expédition.`);
  }
  if (newStatus === 'Shipped') {
    addNotification(db, 'Partner', repair, terminal.partner_id, 'Terminal expédié', `Votre TPE ${serial} a été expédié — confirmez la réception.`);
  }
  if (newStatus === 'Closed' && oldStatus === 'Shipped') {
    addNotification(db, 'Manager', repair, null, 'Ticket clôturé', `Ticket ${serial} clôturé par ${actorName || partnerName}.`);
  }
}

function userCanTransition(role, currentStatus, nextStatus) {
  const transitions = {
    Submitted: { Received: ['Reception'] },
    Received: { Diagnosing: ['Technician'] },
    Diagnosing: {
      Repairing: ['Technician'],
      'No fault / scrap': ['Technician'],
      'Awaiting approval': ['Technician']
    },
    'Awaiting approval': {
      Repairing: ['Partner'],
      'Ready to ship': ['Partner']
    },
    Repairing: { 'QC check': ['Technician'] },
    'QC check': {
      'Ready to ship': ['Technician'],
      Repairing: ['Technician']
    },
    'No fault / scrap': { 'Ready to ship': ['Technician'] },
    'Ready to ship': { Shipped: ['Reception'] },
    Shipped: { Closed: ['Partner'] }
  };
  return Boolean(transitions[currentStatus] && transitions[currentStatus][nextStatus] &&
    transitions[currentStatus][nextStatus].some(allowedRole => normalizedRole(allowedRole) === normalizedRole(role)));
}

// Healthcheck
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', mode: 'Local JSON Pro' });
});

// 0. REGISTER (Nouveau compte)
app.post('/api/register', (req, res) => {
  const { name, full_name, email, password, role, partner_name } = req.body;
  const userName = typeof name === 'string' ? name.trim() : (typeof full_name === 'string' ? full_name.trim() : '');
  const userEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const userPassword = typeof password === 'string' ? password : '';
  const userRole = role;
  if (!userName || !userEmail || !userPassword) {
    return res.status(400).json({ error: "Tous les champs sont obligatoires !" });
  }
  if (!VALID_ROLES.includes(userRole)) {
    return res.status(400).json({ error: "Choisissez un rôle valide !" });
  }
  if (userRole === 'Partner' && (typeof partner_name !== 'string' || !partner_name.trim())) {
    return res.status(400).json({ error: "Le nom du partenaire est obligatoire !" });
  }

  const db = readDB();
  if (db.users.find(u => u.email.toLowerCase() === userEmail)) {
    return res.status(409).json({ error: "Cet email existe déjà !" });
  }

  let partnerId = null;
  if (userRole === 'Partner') {
    const pName = partner_name.trim();
    let existingPartner = db.partners.find(p => p.name.toLowerCase() === pName.toLowerCase());
    if (!existingPartner) {
      existingPartner = { id: db.partners.length + 1, name: pName };
      db.partners.push(existingPartner);
    }
    partnerId = existingPartner.id;
  }

  const newUser = {
    id: Date.now(),
    name: userName,
    email: userEmail,
    password: userPassword,
    role: userRole,
    partner_id: partnerId
  };
  db.users.push(newUser);
  writeDB(db);

  res.status(201).json(getPublicUser(newUser, db));
});

// 1. LOGIN RÉEL (Avec Rôle)
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const db = readDB();
  const user = db.users.find(u => u.email.toLowerCase() === (email || '').toLowerCase() && u.password === password);
  if (!user) {
    return res.status(401).json({ error: "Email ou Mot de passe incorrect !" });
  }
  res.json(getPublicUser(user, db));
});

app.use('/api', (req, res, next) => {
  const authorization = req.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const userId = sessions.get(token);
  if (!userId) return res.status(401).json({ error: 'Authentification requise.' });
  const db = readDB();
  const user = db.users.find(entry => String(entry.id) === String(userId));
  if (!user) {
    sessions.delete(token);
    return res.status(401).json({ error: 'Session invalide.' });
  }
  req.user = user;
  req.sessionToken = token;
  next();
});

app.post('/api/logout', (req, res) => {
  sessions.delete(req.sessionToken);
  res.json({ success: true });
});

app.get('/api/notifications', (req, res) => {
  const role = normalizedRole(req.query.role || req.user.role);
  if (!['partner', 'reception', 'technician', 'manager'].includes(role)) {
    return res.status(400).json({ error: 'Rôle invalide.' });
  }
  if (role !== normalizedRole(req.user.role)) {
    return res.status(403).json({ error: 'Notifications non autorisées pour ce rôle.' });
  }
  const db = readDB();
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner') {
    const requestedPartnerId = String(req.query.partner_id || '').trim();
    const requestedPartnerName = String(req.query.partner_name || '').trim();
    if (!partner ||
        (requestedPartnerId && requestedPartnerId !== String(partner.id)) ||
        (requestedPartnerName && normalizedRole(requestedPartnerName) !== normalizedRole(partner.name))) {
      return res.status(403).json({ error: 'Notifications non autorisées pour ce partenaire.' });
    }
  }
  const notifications = db.notifications.filter(notification =>
    notificationRole(notification) === role &&
    (role !== 'partner' || notificationTargetsPartner(notification, partner))
  )
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(notifications.map(notification => ({
    ...notification,
    target_role: notificationRole(notification),
    target_partner_id: notification.target_partner_id ?? notification.partner_id ?? null,
    read: !notificationIsUnread(notification),
    is_read: !notificationIsUnread(notification)
  })));
});

app.put('/api/notifications/read-all', (req, res) => {
  const db = readDB();
  const readAt = new Date().toISOString();
  const role = normalizedRole(req.user.role);
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner' && !partner) {
    return res.status(403).json({ error: 'Aucun partenaire associé à ce compte.' });
  }
  const notifications = db.notifications.filter(notification =>
    notificationRole(notification) === role &&
    (role !== 'partner' || notificationTargetsPartner(notification, partner))
  );
  notifications.forEach(notification => {
    notification.is_read = true;
    notification.read = true;
    notification.read_at = readAt;
  });
  writeDB(db);
  res.json({ success: true, updated: notifications.length });
});

app.put('/api/notifications/:id/read', (req, res) => {
  const db = readDB();
  const notification = db.notifications.find(entry => entry.id === req.params.id);
  const role = normalizedRole(req.user.role);
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner' && !partner) {
    return res.status(404).json({ error: 'Notification introuvable.' });
  }
  if (!notification || notificationRole(notification) !== role ||
      (role === 'partner' && !notificationTargetsPartner(notification, partner))) {
    return res.status(404).json({ error: 'Notification introuvable.' });
  }
  notification.is_read = true;
  notification.read = true;
  notification.read_at = new Date().toISOString();
  writeDB(db);
  res.json({ success: true, notification });
});

// 2. LISTES STANDARD (Problèmes, Pièces)
app.get('/api/metadata', (req, res) => {
  const db = readDB();
  res.json({ problems: db.problem_list, parts: db.part_list });
});

// 2.5 LISTE DE TOUS LES TERMINAUX
app.get('/api/terminals', (req, res) => {
  const db = readDB();
  const list = db.terminals.filter(t => partnerOwns(req, t.partner_id));
  const enriched = list
    .sort((a, b) => a.serial_number.localeCompare(b.serial_number))
    .map(t => {
      const partner = db.partners.find(p => p.id === t.partner_id);
      const repairCount = db.repairs.filter(r => r.serial_number === t.serial_number).length;
      return {
        ...t,
        partner_name: partner ? partner.name : 'N/A',
        repair_count: repairCount,
        is_under_warranty: isUnderWarranty(t),
        warranty_days_remaining: warrantyDaysRemaining(t)
      };
    });
  res.json(enriched);
});

// 3. FICHE TERMINAL COMPLÈTE
app.get('/api/terminals/:serial', (req, res) => {
  const { serial } = req.params;
  const db = readDB();
  const terminal = db.terminals.find(t => t.serial_number === serial);
  if (!terminal || !partnerOwns(req, terminal.partner_id)) {
    return res.status(404).json({ error: "Terminal introuvable dans la base !" });
  }
  const partner = db.partners.find(p => p.id === terminal.partner_id);
  const history = db.repairs
    .filter(r => r.serial_number === serial)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(r => {
      const prob = db.problem_list.find(pl => pl.id === r.reported_problem_id);
      return { ...r, problem_label: prob ? prob.label : 'Autre' };
    });

  res.json({
    ...terminal,
    partner_name: partner ? partner.name : 'N/A',
    is_under_warranty: isUnderWarranty(terminal),
    warranty_days_remaining: warrantyDaysRemaining(terminal),
    repair_count: history.length,
    repair_history: history
  });
});

// 4. RÉCUPÉRER TOUTES LES RÉPARATIONS
app.get('/api/repairs', (req, res) => {
  const db = readDB();
  let enriched = db.repairs.filter(r => {
    const terminal = db.terminals.find(term => term.serial_number === r.serial_number);
    return terminal && partnerOwns(req, terminal.partner_id);
  }).map(r => {
    const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
    const p = db.partners.find(part => part.id === t.partner_id);
    const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
    return {
      ...r,
      model: t.model || 'Feitian F20',
      batch_number: t.batch_number || 'N/A',
      purchase_date: t.purchase_date,
      warranty_end_date: t.warranty_end_date,
      partner_id: t.partner_id,
      partner_name: p ? p.name : 'N/A',
      problem_label: pl ? pl.label : 'Diagnostic requis',
      repair_count: db.repairs.filter(entry => entry.serial_number === r.serial_number).length,
      previous_repair_count: Math.max(0, db.repairs.filter(entry => entry.serial_number === r.serial_number).length - 1),
      is_under_warranty: isUnderWarranty(t),
      warranty_days_remaining: warrantyDaysRemaining(t),
      status_history: db.status_history.filter(event => event.repair_id === r.id)
    };
  });
  enriched.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(enriched);
});

// 5. DÉTAILS D'UNE RÉPARATION
app.get('/api/repairs/:id', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const r = db.repairs.find(rep => rep.id === id);
  if (!r) return res.status(404).json({ error: "Not found" });

  const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
  if (!partnerOwns(req, t.partner_id)) return res.status(404).json({ error: "Not found" });
  const p = db.partners.find(part => part.id === t.partner_id);
  const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
  const statusHistory = db.status_history.filter(h => h.repair_id === id);
  const partsUsed = db.parts_used
    .filter(pu => pu.repair_id === id)
    .map(pu => {
      const pt = db.part_list.find(part => part.id === pu.part_id) || {};
      return { id: pu.id, quantity: pu.quantity, name: pt.name, price: pt.price };
    });

  res.json({
    ...r,
    model: t.model || 'Feitian F20',
    batch_number: t.batch_number,
    purchase_date: t.purchase_date,
    warranty_end_date: t.warranty_end_date,
    partner_id: t.partner_id,
    partner_name: p ? p.name : 'N/A',
    problem_label: pl ? pl.label : 'Diagnostic requis',
    is_under_warranty: isUnderWarranty(t),
    repair_count: db.repairs.filter(entry => entry.serial_number === r.serial_number).length,
    previous_repair_count: Math.max(0, db.repairs.filter(entry => entry.serial_number === r.serial_number).length - 1),
    warranty_days_remaining: warrantyDaysRemaining(t),
    status_history: statusHistory,
    parts_used: partsUsed
  });
});

// 6. CRÉER DEMANDE MULTI-TPE + DÉTECTION DÉJÀ RÉPARÉ
app.post('/api/requests', (req, res) => {
  const { user_name, items } = req.body;
  if (req.user.role !== 'Partner') return res.status(403).json({ error: 'Seul un partenaire peut créer une demande.' });
  if (!Array.isArray(items) || items.length === 0 || items.some(item =>
    !item || typeof item.serial_number !== 'string' || !item.serial_number.trim())) {
    return res.status(400).json({ error: "Ajoutez au moins un terminal !" });
  }

  const db = readDB();
  const partner_id = req.user.partner_id;
  if (partner_id == null) return res.status(403).json({ error: 'Aucun partenaire associé à ce compte.' });
  for (const item of items) {
    const serial = item.serial_number.trim();
    const existingTerminal = db.terminals.find(entry => entry.serial_number.toLowerCase() === serial.toLowerCase());
    if (existingTerminal && String(existingTerminal.partner_id) !== String(partner_id)) {
      return res.status(403).json({ error: `Le terminal ${serial} appartient à un autre partenaire.` });
    }
    if (!existingTerminal && (
      typeof item.model !== 'string' || !item.model.trim() ||
      typeof item.purchase_date !== 'string' || Number.isNaN(Date.parse(item.purchase_date))
    )) {
      return res.status(400).json({ error: `Le modèle et la date d’achat sont requis pour le nouveau terminal ${serial}.` });
    }
  }
  const requestId = `REQ-${Date.now()}`;
  const requestCreatedAt = new Date().toISOString();
  db.repair_requests.push({ id: requestId, partner_id, created_at: requestCreatedAt });

  const createdRepairs = [];

  items.forEach((item, i) => {
    const serial = item.serial_number.trim();
    let term = db.terminals.find(t => t.serial_number.toLowerCase() === serial.toLowerCase());
    if (term && String(term.partner_id) !== String(partner_id)) {
      return;
    }
    if (!term) {
      const purchaseDate = typeof item.purchase_date === 'string' && !Number.isNaN(Date.parse(item.purchase_date))
        ? new Date(`${item.purchase_date.slice(0, 10)}T00:00:00Z`)
        : new Date();
      const warrantyEndDate = new Date(purchaseDate);
      warrantyEndDate.setUTCFullYear(warrantyEndDate.getUTCFullYear() + 1);
      term = {
        serial_number: serial,
        model: typeof item.model === 'string' && item.model.trim() ? item.model.trim() : 'Feitian F20',
        partner_id: partner_id || 1,
        batch_number: item.batch_number || 'BATCH-2026-01',
        purchase_date: purchaseDate.toISOString().split('T')[0],
        warranty_end_date: warrantyEndDate.toISOString().split('T')[0]
      };
      db.terminals.push(term);
    }

    const prevCount = db.repairs.filter(r => r.serial_number === serial).length;
    const isRepeat = prevCount > 0;
    const repairId = `REP-${Date.now()}-${i + 1}`;

    db.repairs.push({
      id: repairId,
      request_id: requestId,
      serial_number: serial,
      reported_problem_id: db.problem_list.some(problem => String(problem.id) === String(item.problem_id))
        ? item.problem_id : db.problem_list[0] && db.problem_list[0].id,
      technician_diagnosis: null,
      status: 'Submitted',
      is_repeat_repair: isRepeat,
      photo_url: item.photo_url || null,
      created_at: requestCreatedAt
    });

    db.status_history.push({
      id: `${Date.now()}-${i}`,
      repair_id: repairId,
      old_status: null,
      new_status: 'Submitted',
      changed_by: req.user.name,
      changed_at: requestCreatedAt,
      status: 'Submitted',
      date: requestCreatedAt,
      user_name: req.user.name,
      role: req.user.role,
      note: ''
    });

    createdRepairs.push({ repairId, serial_number: serial, is_repeat_repair: isRepeat });
    addNotification(
      db,
      'Reception',
      db.repairs[db.repairs.length - 1],
      null,
      'Nouvelle demande partenaire',
      `Nouvelle demande de ${req.user.name} : TPE ${serial}.`
    );
    addNotification(
      db,
      'Manager',
      db.repairs[db.repairs.length - 1],
      null,
      'Nouvelle demande partenaire',
      `Nouvelle demande de ${req.user.name} : TPE ${serial}.`
    );
  });

  if (createdRepairs.length !== items.length) {
    return res.status(403).json({ error: 'Un ou plusieurs terminaux appartiennent à un autre partenaire.' });
  }
  writeDB(db);
  res.status(201).json({ requestId, repairs: createdRepairs });
});

const saveRepairDiagnosis = (req, res) => {
  const { diagnosis, part_ids } = req.body;
  const db = readDB();
  const repair = db.repairs.find(entry => entry.id === req.params.id);
  if (!repair) return res.status(404).json({ error: 'Repair introuvable.' });
  if (req.user.role !== 'Technician') return res.status(403).json({ error: 'Action réservée au Technicien.' });
  if (!['Diagnosing', 'Repairing'].includes(repair.status)) {
    return res.status(409).json({ error: 'Le diagnostic ne peut pas être modifié à cette étape.' });
  }
  if (typeof diagnosis !== 'string' || !diagnosis.trim()) {
    return res.status(400).json({ error: 'Saisissez le diagnostic avant de l’enregistrer.' });
  }
  const validPartIds = Array.isArray(part_ids)
    ? [...new Set(part_ids)].filter(partId => db.part_list.some(part => String(part.id) === String(partId)))
    : [];
  if (Array.isArray(part_ids) && validPartIds.length !== new Set(part_ids).size) {
    return res.status(400).json({ error: 'Une ou plusieurs pièces sélectionnées sont invalides.' });
  }
  repair.technician_diagnosis = diagnosis.trim();
  repair.diagnosis_part_ids = validPartIds;
  const timestamp = new Date().toISOString();
  db.status_history.push({
    id: `${Date.now()}-diagnosis`,
    repair_id: repair.id,
    old_status: repair.status,
    new_status: repair.status,
    changed_by: req.user.name,
    changed_at: timestamp,
    status: repair.status,
    date: timestamp,
    user_name: req.user.name,
    role: req.user.role,
    note: repair.technician_diagnosis
  });
  writeDB(db);
  res.json({ success: true, diagnosis: repair.technician_diagnosis, part_ids: validPartIds });
};

app.put('/api/repairs/:id/diagnosis', saveRepairDiagnosis);

// 7. WORKFLOW 10 ÉTATS + TRAÇABILITÉ
const transitionRepair = (req, res, requestedStatus) => {
  const { id } = req.params;
  const { diagnosis, part_ids, labor_cost, decision } = req.body;
  const new_status = requestedStatus || req.body.new_status || req.body.status;
  const db = readDB();

  const repair = db.repairs.find(r => r.id === id);
  if (!repair) return res.status(404).json({ error: "Repair introuvable" });
  const terminal = db.terminals.find(t => t.serial_number === repair.serial_number);
  if (!terminal || !partnerOwns(req, terminal.partner_id)) return res.status(404).json({ error: "Repair introuvable" });
  if (repair.status === 'Awaiting approval' &&
      (!isPartnerRequest(req) || String(req.user.partner_id) !== String(terminal.partner_id))) {
    return res.status(403).json({ error: 'Seul le partenaire propriétaire peut décider de ce devis.' });
  }
  if (!VALID_STATUSES.includes(new_status) || !userCanTransition(req.user.role, repair.status, new_status)) {
    return res.status(403).json({ error: `Transition ${repair.status} → ${new_status} interdite pour ce rôle.` });
  }

  const forceOutOfWarranty = req.body.force_out_of_warranty === true;
  if (forceOutOfWarranty && (req.user.role !== 'Technician' || repair.status !== 'Diagnosing' || new_status !== 'Awaiting approval')) {
    return res.status(403).json({ error: 'Le forçage hors garantie est réservé au devis du technicien.' });
  }
  const underWarranty = isUnderWarranty(terminal) && !forceOutOfWarranty;
  if (repair.status === 'Diagnosing' && new_status === 'Repairing' && !underWarranty) {
    return res.status(400).json({ error: 'Un terminal hors garantie doit recevoir un devis approuvé.' });
  }
  if (repair.status === 'Diagnosing' && new_status === 'Awaiting approval' && underWarranty) {
    return res.status(400).json({ error: 'Un terminal sous garantie ne nécessite pas de devis.' });
  }
  if (typeof diagnosis === 'string') repair.technician_diagnosis = diagnosis.trim();
  if (repair.status === 'Diagnosing' && new_status === 'Repairing' && !repair.technician_diagnosis) {
    return res.status(400).json({ error: 'Saisissez le diagnostic avant de lancer la réparation.' });
  }
  if (repair.status === 'Diagnosing' && new_status === 'Awaiting approval' && !repair.technician_diagnosis) {
    return res.status(400).json({ error: 'Saisissez le diagnostic avant de créer le devis.' });
  }

  const oldStatus = repair.status;
  const timestamp = new Date().toISOString();
  const validPartIds = Array.isArray(part_ids)
    ? [...new Set(part_ids)].filter(partId => db.part_list.some(part => String(part.id) === String(partId)))
    : [];
  if (Array.isArray(part_ids) && validPartIds.length !== new Set(part_ids).size) {
    return res.status(400).json({ error: 'Une ou plusieurs pièces sélectionnées sont invalides.' });
  }
  if (Array.isArray(part_ids)) repair.diagnosis_part_ids = validPartIds;

  if (repair.status === 'Diagnosing' && new_status === 'Awaiting approval') {
    repair.force_out_of_warranty = forceOutOfWarranty;
    const labor = Number(labor_cost);
    if (!Number.isFinite(labor) || labor < 0) {
      return res.status(400).json({ error: 'Le coût de main-d’œuvre doit être un montant positif ou nul.' });
    }
    if (typeof diagnosis === 'string' && diagnosis.trim()) repair.technician_diagnosis = diagnosis.trim();
    const partsTotal = validPartIds.reduce((total, partId) => {
      const part = db.part_list.find(entry => String(entry.id) === String(partId));
      return total + Number(part.price || 0);
    }, 0);
    repair.quote = {
      parts: validPartIds.map(partId => {
        const part = db.part_list.find(entry => String(entry.id) === String(partId));
        return { part_id: part.id, name: part.name, price: Number(part.price || 0) };
      }),
      labor_cost: labor,
      total: partsTotal + labor,
      created_at: timestamp,
      status: 'pending'
    };
  }

  if (repair.status === 'Awaiting approval' && repair.quote) {
    repair.quote.status = new_status === 'Repairing' ? 'approved' : 'rejected';
    repair.quote.decided_by = req.user.name;
    repair.quote.decided_at = timestamp;
    repair.quote.decision = decision || (new_status === 'Repairing' ? 'approved' : 'rejected');
  }

  const replacementPartIds = validPartIds.length ? validPartIds :
    repair.quote && repair.quote.status === 'approved' ? repair.quote.parts.map(part => part.part_id) : [];
  if (new_status === 'Repairing' && replacementPartIds.length > 0) {
    replacementPartIds.forEach((partId, idx) => {
      const alreadyUsed = db.parts_used.some(part => part.repair_id === id && String(part.part_id) === String(partId));
      if (!alreadyUsed) db.parts_used.push({ id: `${Date.now()}-${idx}`, repair_id: id, part_id: partId, quantity: 1 });
    });
  }

  repair.status = new_status;
  if (oldStatus === 'Shipped' && new_status === 'Closed' && req.user.role === 'Partner') {
    repair.partner_received_at = timestamp;
  }
  db.status_history.push({
    id: `${Date.now()}-transition`,
    repair_id: id,
    old_status: oldStatus,
    new_status: new_status,
    changed_by: req.user.name,
    changed_at: timestamp,
    status: new_status,
    date: timestamp,
    user_name: req.user.name,
    role: req.user.role,
    note: typeof req.body.note === 'string' ? req.body.note : (typeof diagnosis === 'string' ? diagnosis : '')
  });

  notifyRepairStatus(db, repair, terminal, oldStatus, new_status, req.user.name);
  writeDB(db);
  res.json({ success: true, old_status: oldStatus, new_status, quote: repair.quote || null });
};

app.put('/api/repairs/:id/transition', transitionRepair);
app.put('/api/repairs/:id/status', transitionRepair);
app.post('/api/repairs/:id/status', transitionRepair);
app.post('/api/repairs/:id/quote-decision', (req, res) => {
  if (!isPartnerRequest(req)) {
    return res.status(403).json({ error: 'Seul le partenaire propriétaire peut décider de ce devis.' });
  }

  const db = readDB();
  const repair = db.repairs.find(entry => entry.id === req.params.id);
  if (!repair) return res.status(404).json({ error: 'Repair introuvable.' });
  const terminal = db.terminals.find(entry => entry.serial_number === repair.serial_number);
  if (!terminal || String(req.user.partner_id) !== String(terminal.partner_id)) {
    return res.status(403).json({ error: 'Seul le partenaire propriétaire peut décider de ce devis.' });
  }
  if (repair.status !== 'Awaiting approval' || !repair.quote || repair.quote.status !== 'pending') {
    return res.status(409).json({ error: 'Ce devis n’est plus en attente de décision.' });
  }

  const decision = String(req.body.decision || '').trim().toLowerCase();
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'La décision doit être approved ou rejected.' });
  }
  return transitionRepair(req, res, decision === 'approved' ? 'Repairing' : 'Ready to ship');
});
const diagnoseRepair = (req, res) => {
  if (typeof req.body.new_status === 'string' || typeof req.body.status === 'string') {
    return transitionRepair(req, res);
  }
  return saveRepairDiagnosis(req, res);
};
app.put('/api/repairs/:id/diagnose', diagnoseRepair);
app.post('/api/repairs/:id/diagnose', diagnoseRepair);

app.post('/api/repairs/:id/confirm-receipt', (req, res) => {
  const db = readDB();
  const repair = db.repairs.find(entry => entry.id === req.params.id);
  if (!repair || req.user.role !== 'Partner') return res.status(404).json({ error: 'Repair introuvable' });
  const terminal = db.terminals.find(entry => entry.serial_number === repair.serial_number);
  if (!terminal || !partnerOwns(req, terminal.partner_id) || repair.status !== 'Closed') {
    return res.status(403).json({ error: 'La réception finale ne peut pas être confirmée.' });
  }
  if (repair.partner_received_at) return res.status(409).json({ error: 'Réception déjà confirmée.' });
  const timestamp = new Date().toISOString();
  repair.partner_received_at = timestamp;
  db.status_history.push({
    id: `${Date.now()}-receipt`,
    repair_id: repair.id,
    old_status: 'Closed',
    new_status: 'Closed',
    changed_by: req.user.name,
    changed_at: timestamp,
    status: 'Closed',
    date: timestamp,
    user_name: req.user.name,
    role: req.user.role,
    note: 'Réception finale confirmée par le partenaire'
  });
  writeDB(db);
  res.json({ success: true, partner_received_at: timestamp });
});

// 8. STATISTIQUES MANAGER
app.get('/api/stats', (req, res) => {
  if (req.user.role !== 'Manager') return res.status(403).json({ error: 'Statistiques réservées au Manager.' });
  const db = readDB();
  const total_repairs = db.repairs.length;
  const repeat_repairs = db.repairs.filter(r => r.is_repeat_repair).length;

  const statusMap = {};
  db.repairs.forEach(r => {
    statusMap[r.status] = (statusMap[r.status] || 0) + 1;
  });
  const by_status = Object.entries(statusMap)
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count);

  const partMap = {};
  db.parts_used.forEach(pu => {
    const pt = db.part_list.find(p => p.id === pu.part_id);
    if (pt) partMap[pt.name] = (partMap[pt.name] || 0) + pu.quantity;
  });
  const top_parts = Object.entries(partMap)
    .map(([name, total_used]) => ({ name, total_used }))
    .sort((a, b) => b.total_used - a.total_used)
    .slice(0, 5);

  const repairDurations = db.repairs.map(repair => {
    const history = db.status_history.filter(entry => entry.repair_id === repair.id);
    const received = history.find(entry => entry.new_status === 'Received');
    const completed = history.find(entry => ['Ready to ship', 'Shipped', 'Closed'].includes(entry.new_status));
    if (!received || !completed) return null;
    const duration = new Date(completed.changed_at) - new Date(received.changed_at);
    return Number.isFinite(duration) && duration >= 0 ? duration : null;
  }).filter(duration => duration !== null);
  const averageRepairMs = repairDurations.length
    ? repairDurations.reduce((total, duration) => total + duration, 0) / repairDurations.length
    : 0;
  const failuresByBatch = {};
  db.terminals.forEach(terminal => {
    const batch = terminal.batch_number || 'N/A';
    const entry = failuresByBatch[batch] || { batch_number: batch, terminal_count: 0, failed_count: 0, rate: 0 };
    entry.terminal_count += 1;
    if (db.repairs.some(repair => repair.serial_number === terminal.serial_number)) entry.failed_count += 1;
    failuresByBatch[batch] = entry;
  });
  const failures_per_batch = Object.values(failuresByBatch).map(entry => ({
    ...entry,
    rate: entry.terminal_count ? Math.round(entry.failed_count / entry.terminal_count * 10000) / 100 : 0
  })).sort((a, b) => b.rate - a.rate);

  res.json({
    total_repairs,
    repeat_repairs,
    by_status,
    top_parts,
    mttr: {
      milliseconds: Math.round(averageRepairMs),
      hours: Math.round(averageRepairMs / 3600000 * 100) / 100,
      days: Math.round(averageRepairMs / 86400000 * 100) / 100,
      completed_repairs: repairDurations.length
    },
    failures_per_batch
  });
});

// 9. IMPORT EXCEL COMPLET
app.post('/api/import-excel', upload.single('file'), (req, res) => {
  if (!['Manager', 'Reception'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Import réservé aux rôles Manager et Reception.' });
  }
  if (!req.file) return res.status(400).json({ error: "Aucun fichier envoyé" });

  const db = readDB();
  const workbook = xlsx.read(req.file.buffer, { type: 'buffer', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return res.status(400).json({ error: 'Le fichier ne contient aucune feuille.' });
  const rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });

  let importedCount = 0;
  let repeatCount = 0;
  let terminalsCreated = 0;
  let problemsCreated = 0;
  let partsCreated = 0;
  let skippedCount = 0;
  const nextYear = new Date();
  nextYear.setFullYear(nextYear.getFullYear() + 8);

  rows.forEach((row, i) => {
    const normalized = Object.fromEntries(Object.entries(row).map(([key, value]) => [
      String(key).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''),
      value
    ]));
    const valueFor = (...keys) => {
      for (const key of keys) {
        const value = normalized[key];
        if (value !== undefined && String(value).trim()) return value;
      }
      return '';
    };
    const serial = String(valueFor('serial', 'sn', 'serialnumber', 'numerodeserie', 'numero', 'terminal')).trim();
    if (!serial) {
      skippedCount++;
      return;
    }

    const model = String(valueFor('model', 'modele', 'terminalmodel') || 'Feitian F20').trim();
    const partnerName = String(valueFor('partner', 'partenaire', 'client', 'banque') || 'Atlas Payments').trim();
    const batch = String(valueFor('batch', 'lot', 'batchnumber', 'numerodelot') || 'BATCH-IMPORT').trim();
    const rawStatus = String(valueFor('status', 'statut', 'etat') || '').trim().toLowerCase();
    const problem = String(valueFor('problem', 'panne', 'probleme', 'diagnostic') || 'Import Excel').trim();
    const partName = String(valueFor('part', 'piece', 'piecereplacee', 'replacementpart') || '').trim();
    const sourceFile = String(req.body.format || req.body.file_type || req.file.originalname || '').toLowerCase();
    const statusKey = rawStatus.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '').trim();
    const matchingStatus = VALID_STATUSES.find(status =>
      status.toLowerCase() === rawStatus || status.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === statusKey
    );
    const normalizedStatus = ['repare', 'repaired', 'closed', 'termine', 'terminee'].includes(statusKey) ||
      sourceFile.includes('repar')
      ? 'Closed'
      : ['defectueux', 'defective', 'en panne', 'enpanne', 'faulty'].includes(statusKey) ||
        sourceFile.includes('defect') || sourceFile.includes('panne') || sourceFile.includes('total-faulty')
        ? 'Submitted' : matchingStatus || 'Closed';

    let term = db.terminals.find(t => t.serial_number.toLowerCase() === serial.toLowerCase());
    const existingPartner = db.partners.find(p => p.name.toLowerCase() === partnerName.toLowerCase());
    if (term) {
      const currentPartner = db.partners.find(p => String(p.id) === String(term.partner_id));
      if (!currentPartner || currentPartner.name.toLowerCase() !== partnerName.toLowerCase()) {
        skippedCount++;
        return;
      }
    }
    let partner = db.partners.find(p => p.name.toLowerCase() === partnerName.toLowerCase());
    if (!partner) {
      partner = { id: Math.max(0, ...db.partners.map(entry => Number(entry.id) || 0)) + 1, name: partnerName };
      db.partners.push(partner);
    }

    const asDate = (value, fallback) => {
      if (!value) return fallback;
      const date = value instanceof Date ? value : new Date(value);
      return Number.isNaN(date.getTime()) ? fallback : date.toISOString().slice(0, 10);
    };
    if (!term) {
      term = {
        serial_number: serial,
        model,
        partner_id: partner.id,
        batch_number: batch,
        purchase_date: asDate(valueFor('purchasedate', 'datedachat', 'purchased'), new Date().toISOString().slice(0, 10)),
        warranty_end_date: asDate(valueFor('warrantyenddate', 'warrantyend', 'findegarantie', 'garantie'), nextYear.toISOString().slice(0, 10))
      };
      db.terminals.push(term);
      terminalsCreated++;
    } else {
      term.model = model || term.model;
      term.batch_number = batch || term.batch_number;
      term.purchase_date = asDate(valueFor('purchasedate', 'datedachat', 'purchased'), term.purchase_date);
      term.warranty_end_date = asDate(valueFor('warrantyenddate', 'warrantyend', 'findegarantie', 'garantie'), term.warranty_end_date);
    }

    const prevCount = db.repairs.filter(r => r.serial_number === term.serial_number).length;
    const isRepeat = prevCount > 0;
    if (isRepeat) repeatCount++;

    const reqId = `IMP-${Date.now()}-${i}`;
    const repairId = `REP-IMP-${Date.now()}-${i}`;
    const problemLabel = problem;
    let problemRecord = db.problem_list.find(entry => entry.label.toLowerCase() === problemLabel.toLowerCase());
    if (!problemRecord && problemLabel !== 'Import Excel') {
      problemRecord = { id: Math.max(0, ...db.problem_list.map(entry => Number(entry.id) || 0)) + 1, label: problemLabel };
      db.problem_list.push(problemRecord);
      problemsCreated++;
    }

    db.repairs.push({
      id: repairId,
      request_id: reqId,
      serial_number: serial,
      reported_problem_id: problemRecord ? problemRecord.id : db.problem_list[0] && db.problem_list[0].id,
      technician_diagnosis: problem,
      status: normalizedStatus,
      is_repeat_repair: isRepeat,
      created_at: new Date().toISOString()
    });

    if (partName) {
      let foundPart = db.part_list.find(p => p.name.toLowerCase().includes(partName.toLowerCase()));
      if (!foundPart) {
        foundPart = { id: Math.max(0, ...db.part_list.map(entry => Number(entry.id) || 0)) + 1, name: partName, price: 0 };
        db.part_list.push(foundPart);
        partsCreated++;
      }
      db.parts_used.push({ id: `${Date.now()}-${i}`, repair_id: repairId, part_id: foundPart.id, quantity: 1 });
    }

    db.status_history.push({
      id: Date.now() + i + 500,
      repair_id: repairId,
      old_status: null,
      new_status: normalizedStatus,
      changed_by: 'Excel Import',
      changed_at: new Date().toISOString(),
      status: normalizedStatus,
      date: new Date().toISOString(),
      user_name: req.user.name,
      role: req.user.role,
      note: `Import Excel : ${req.file.originalname}`
    });

    importedCount++;
  });

  writeDB(db);
  res.json({
    success: true,
    rows: rows.length,
    imported: importedCount,
    repeats: repeatCount,
    terminals_created: terminalsCreated,
    problems_created: problemsCreated,
    parts_created: partsCreated,
    skipped: skippedCount
  });
});

app.listen(5000, '0.0.0.0', () => {
  console.log('🚀 POS Care Backend Pro (100% Local) khddam f http://localhost:5000');
});