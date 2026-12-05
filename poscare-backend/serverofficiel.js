const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const multer = require('multer');
const xlsx = require('xlsx');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({ storage: multer.memoryStorage() });

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: false
});

// 1. LOGIN RÉEL (Avec Rôle)
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.partner_id, p.name as partner_name 
       FROM users u 
       LEFT JOIN partners p ON u.partner_id = p.id 
       WHERE u.email = $1 AND u.password = $2`,
      [email, password]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: "Email ou Mot de passe incorrect !" });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. LISTES STANDARD (Problèmes, Pièces)
app.get('/api/metadata', async (req, res) => {
  try {
    const problems = await pool.query('SELECT * FROM problem_list ORDER BY id');
    const parts = await pool.query('SELECT * FROM part_list ORDER BY id');
    res.json({ problems: problems.rows, parts: parts.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2.5 LISTE DE TOUS LES TERMINAUX (Pour l'onglet Terminals)
app.get('/api/terminals', async (req, res) => {
  const { role, partner_id } = req.query;
  try {
    let query = `
      SELECT t.*, p.name as partner_name,
             (SELECT COUNT(*) FROM repairs r WHERE r.serial_number = t.serial_number) as repair_count
      FROM terminals t
      LEFT JOIN partners p ON t.partner_id = p.id
    `;
    const params = [];
    if (role === 'Partner' && partner_id) {
      query += ` WHERE t.partner_id = $1`;
      params.push(partner_id);
    }
    query += ` ORDER BY t.serial_number ASC`;

    const result = await pool.query(query, params);
    const enriched = result.rows.map(t => ({
      ...t,
      is_under_warranty: new Date(t.warranty_end_date) >= new Date()
    }));
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. FICHE TERMINAL COMPLÈTE (Batch, Purchase Date, Warranty, Historique)
app.get('/api/terminals/:serial', async (req, res) => {
  const { serial } = req.params;
  try {
    const termRes = await pool.query(
      `SELECT t.*, p.name as partner_name 
       FROM terminals t 
       LEFT JOIN partners p ON t.partner_id = p.id 
       WHERE t.serial_number = $1`,
      [serial]
    );
    if (termRes.rows.length === 0) {
      return res.status(404).json({ error: "Terminal introuvable dans la base !" });
    }
    const historyRes = await pool.query(
      `SELECT r.*, pl.label as problem_label 
       FROM repairs r 
       LEFT JOIN problem_list pl ON r.reported_problem_id = pl.id 
       WHERE r.serial_number = $1 
       ORDER BY r.created_at DESC`,
      [serial]
    );
    const terminal = termRes.rows[0];
    const isUnderWarranty = new Date(terminal.warranty_end_date) >= new Date();
    
    res.json({
      ...terminal,
      is_under_warranty: isUnderWarranty,
      repair_history: historyRes.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. RÉCUPÉRER TOUTES LES RÉPARATIONS (Isolation par Partner)
app.get('/api/repairs', async (req, res) => {
  const { role, partner_id } = req.query;
  try {
    let query = `
      SELECT r.*, t.model, t.batch_number, t.purchase_date, t.warranty_end_date, 
             p.name as partner_name, pl.label as problem_label
      FROM repairs r
      JOIN terminals t ON r.serial_number = t.serial_number
      LEFT JOIN partners p ON t.partner_id = p.id
      LEFT JOIN problem_list pl ON r.reported_problem_id = pl.id
    `;
    const params = [];
    if (role === 'Partner' && partner_id) {
      query += ` WHERE t.partner_id = $1`;
      params.push(partner_id);
    }
    query += ` ORDER BY r.created_at DESC`;

    const result = await pool.query(query, params);
    const enriched = result.rows.map(row => ({
      ...row,
      is_under_warranty: new Date(row.warranty_end_date) >= new Date()
    }));
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. DÉTAILS D'UNE RÉPARATION
app.get('/api/repairs/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const repairRes = await pool.query(
      `SELECT r.*, t.model, t.batch_number, t.purchase_date, t.warranty_end_date, 
              p.name as partner_name, pl.label as problem_label
       FROM repairs r
       JOIN terminals t ON r.serial_number = t.serial_number
       LEFT JOIN partners p ON t.partner_id = p.id
       LEFT JOIN problem_list pl ON r.reported_problem_id = pl.id
       WHERE r.id = $1`,
      [id]
    );
    if (repairRes.rows.length === 0) return res.status(404).json({ error: "Not found" });

    const historyRes = await pool.query(
      `SELECT * FROM status_history WHERE repair_id = $1 ORDER BY changed_at ASC`,
      [id]
    );
    const partsRes = await pool.query(
      `SELECT pu.id, pu.quantity, pt.name, pt.price 
       FROM parts_used pu 
       JOIN part_list pt ON pu.part_id = pt.id 
       WHERE pu.repair_id = $1`,
      [id]
    );

    const repair = repairRes.rows[0];
    res.json({
      ...repair,
      is_under_warranty: new Date(repair.warranty_end_date) >= new Date(),
      status_history: historyRes.rows,
      parts_used: partsRes.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. CRÉER DEMANDE MULTI-TPE + DÉTECTION DÉJÀ RÉPARÉ
app.post('/api/requests', async (req, res) => {
  const { partner_id, user_name, items } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Ajoutez au moins un terminal !" });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const requestId = `REQ-${Date.now().toString().slice(-6)}`;
    await client.query(`INSERT INTO repair_requests (id, partner_id) VALUES ($1, $2)`, [requestId, partner_id || 1]);

    const createdRepairs = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const termCheck = await client.query(`SELECT * FROM terminals WHERE serial_number = $1`, [item.serial_number]);
      if (termCheck.rows.length === 0) {
        await client.query(
          `INSERT INTO terminals (serial_number, model, partner_id, batch_number, purchase_date, warranty_end_date) 
           VALUES ($1, $2, $3, $4, CURRENT_DATE, CURRENT_DATE + INTERVAL '1 year')`,
          [item.serial_number, item.model || 'Feitian F20', partner_id || 1, item.batch_number || 'BATCH-2026-01']
        );
      }

      const prevRepairs = await client.query(`SELECT COUNT(*) FROM repairs WHERE serial_number = $1`, [item.serial_number]);
      const isRepeat = parseInt(prevRepairs.rows[0].count) > 0;

      const repairId = `REP-${Date.now().toString().slice(-5)}-${i + 1}`;
      await client.query(
        `INSERT INTO repairs (id, request_id, serial_number, reported_problem_id, status, is_repeat_repair, photo_url)
         VALUES ($1, $2, $3, $4, 'Submitted', $5, $6)`,
        [repairId, requestId, item.serial_number, item.problem_id || 1, isRepeat, item.photo_url || null]
      );

      await client.query(
        `INSERT INTO status_history (repair_id, old_status, new_status, changed_by)
         VALUES ($1, NULL, 'Submitted', $2)`,
        [repairId, user_name || 'Partner']
      );

      createdRepairs.push({ repairId, serial_number: item.serial_number, is_repeat_repair: isRepeat });
    }

    await client.query('COMMIT');
    res.status(201).json({ requestId, repairs: createdRepairs });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// 7. WORKFLOW 10 ÉTATS + TRAÇABILITÉ
app.put('/api/repairs/:id/transition', async (req, res) => {
  const { id } = req.params;
  const { new_status, user_name, diagnosis, part_ids } = req.body;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const currentRes = await client.query(`SELECT status FROM repairs WHERE id = $1`, [id]);
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Repair introuvable" });
    }
    const oldStatus = currentRes.rows[0].status;

    if (diagnosis !== undefined) {
      await client.query(`UPDATE repairs SET status = $1, technician_diagnosis = $2 WHERE id = $3`, [new_status, diagnosis, id]);
    } else {
      await client.query(`UPDATE repairs SET status = $1 WHERE id = $2`, [new_status, id]);
    }

    if (part_ids && Array.isArray(part_ids) && part_ids.length > 0) {
      for (const partId of part_ids) {
        await client.query(`INSERT INTO parts_used (repair_id, part_id, quantity) VALUES ($1, $2, 1)`, [id, partId]);
      }
    }

    await client.query(
      `INSERT INTO status_history (repair_id, old_status, new_status, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [id, oldStatus, new_status, user_name || 'System']
    );

    await client.query('COMMIT');
    res.json({ success: true, old_status: oldStatus, new_status });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// 8. STATISTIQUES MANAGER
app.get('/api/stats', async (req, res) => {
  try {
    const total = await pool.query(`SELECT COUNT(*) FROM repairs`);
    const repeats = await pool.query(`SELECT COUNT(*) FROM repairs WHERE is_repeat_repair = TRUE`);
    const byStatus = await pool.query(`SELECT status, COUNT(*) as count FROM repairs GROUP BY status ORDER BY count DESC`);
    const topParts = await pool.query(
      `SELECT pt.name, SUM(pu.quantity) as total_used 
       FROM parts_used pu 
       JOIN part_list pt ON pu.part_id = pt.id 
       GROUP BY pt.name 
       ORDER BY total_used DESC LIMIT 5`
    );

    res.json({
      total_repairs: parseInt(total.rows[0].count),
      repeat_repairs: parseInt(repeats.rows[0].count),
      by_status: byStatus.rows,
      top_parts: topParts.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. IMPORT EXCEL COMPLET (Avec Pièces & Répétitions)
app.post('/api/import-excel', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Aucun fichier envoyé" });

  const client = await pool.connect();
  try {
    const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);

    const partsCatalog = await client.query(`SELECT id, name FROM part_list`);

    await client.query('BEGIN');
    let importedCount = 0;
    let repeatCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const serial = String(
        row['Serial'] || row['S/N'] || row['serial_number'] || row['Numero de serie'] || row['Numéro de série'] || ''
      ).trim();

      if (!serial) continue;

      const model = String(row['Model'] || row['Modèle'] || row['modele'] || 'Feitian F20').trim();
      const partnerName = String(row['Partner'] || row['Client'] || row['Banque'] || 'Atlas Payments').trim();
      const batch = String(row['Batch'] || row['Lot'] || 'BATCH-IMPORT').trim();
      const rawStatus = String(row['Status'] || row['Statut'] || 'Closed').trim();
      const partName = String(row['Part'] || row['Piece'] || row['Pièce'] || '').trim();

      let partnerRes = await client.query(`SELECT id FROM partners WHERE name = $1`, [partnerName]);
      let partnerId = partnerRes.rows[0]?.id;
      if (!partnerId) {
        const insP = await client.query(`INSERT INTO partners (name) VALUES ($1) RETURNING id`, [partnerName]);
        partnerId = insP.rows[0].id;
      }

      const termCheck = await client.query(`SELECT * FROM terminals WHERE serial_number = $1`, [serial]);
      if (termCheck.rows.length === 0) {
        await client.query(
          `INSERT INTO terminals (serial_number, model, partner_id, batch_number, purchase_date, warranty_end_date) 
           VALUES ($1, $2, $3, $4, CURRENT_DATE - INTERVAL '4 months', CURRENT_DATE + INTERVAL '8 months')`,
          [serial, model, partnerId, batch]
        );
      }

      const prevRepairs = await client.query(`SELECT COUNT(*) FROM repairs WHERE serial_number = $1`, [serial]);
      const isRepeat = parseInt(prevRepairs.rows[0].count) > 0;
      if (isRepeat) repeatCount++;

      const reqId = `IMP-${Date.now().toString().slice(-5)}`;
      await client.query(`INSERT INTO repair_requests (id, partner_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [reqId, partnerId]);

      const repairId = `REP-IMP-${Date.now().toString().slice(-4)}-${i}`;
      await client.query(
        `INSERT INTO repairs (id, request_id, serial_number, reported_problem_id, technician_diagnosis, status, is_repeat_repair)
         VALUES ($1, $2, $3, 1, $4, $5, $6)`,
        [repairId, reqId, serial, String(row['Problem'] || row['Panne'] || row['Diagnostic'] || 'Import Excel'), rawStatus, isRepeat]
      );

      if (partName) {
        const foundPart = partsCatalog.rows.find(p => p.name.toLowerCase().includes(partName.toLowerCase()));
        if (foundPart) {
          await client.query(`INSERT INTO parts_used (repair_id, part_id, quantity) VALUES ($1, $2, 1)`, [repairId, foundPart.id]);
        }
      }

      await client.query(
        `INSERT INTO status_history (repair_id, old_status, new_status, changed_by)
         VALUES ($1, NULL, $2, 'Excel Import')`,
        [repairId, rawStatus]
      );

      importedCount++;
    }

    await client.query('COMMIT');
    res.json({ success: true, imported: importedCount, repeats: repeatCount });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 POS Care Backend Pro khddam f http://localhost:${PORT}`);
});