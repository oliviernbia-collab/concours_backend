/**
 * Géographie administrative : 14 districts (table regions, dont 2 districts autonomes) et 31 régions (admin_regions).
 * Contrôle qu'une région choisie appartient bien au district ; elle est obligatoire hors districts autonomes.
 */
const { one } = require('../config/db');
const { badRequest } = require('./errors');

async function checkAdminRegion(districtId, adminRegionId) {
  const { n } = await one('SELECT COUNT(*) AS n FROM admin_regions WHERE district_id = ?', [districtId]);
  if (!n) return null; // district autonome (Abidjan, Yamoussoukro) : pas de région
  if (!adminRegionId) throw badRequest('Choisissez la région de l’établissement.');
  const ok = await one('SELECT id FROM admin_regions WHERE id = ? AND district_id = ?', [adminRegionId, districtId]);
  if (!ok) throw badRequest('Cette région n’appartient pas au district choisi.');
  return Number(adminRegionId);
}

module.exports = { checkAdminRegion };
