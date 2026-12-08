/**
 * Helper terpadu untuk resolusi & pemetaan Master Konsep per video.
 * Mendukung format baru berbasis ID unik (`id:<concept_id>`) agar beberapa
 * produk yang sama-sama memiliki `No. 1`, `No. 2`, dst. tidak pernah bentrok,
 * sekaligus tetap kompatibel dengan data lama yang menyimpan `no_konsep` angka.
 */

export function getConceptOptionValue(concept: any): string {
  if (concept?.id !== undefined && concept?.id !== null && String(concept.id).trim() !== '') {
    return `id:${concept.id}`;
  }
  return String(concept?.no_konsep ?? '');
}

export function resolveMasterConcept(
  rawConceptValue: unknown,
  masterConcepts: any[],
  videoSkuId?: number | null
): any | null {
  if (!Array.isArray(masterConcepts) || masterConcepts.length === 0) return null;

  const raw = String(rawConceptValue ?? '').trim();
  if (!raw || raw.includes('Auto-detected')) return null;

  // Format baru: `id:<id>` -> pencocokan eksak per baris campaign_concepts.id
  if (raw.startsWith('id:')) {
    const targetId = raw.slice(3).trim();
    return masterConcepts.find((c: any) => String(c?.id ?? '') === targetId) || null;
  }

  // Kompatibilitas data lama: hanya menyimpan `no_konsep` (mis. "1", "2")
  const rawNum = Number(raw);
  const candidates = masterConcepts.filter((c: any) => {
    const cNoStr = String(c?.no_konsep ?? '').trim();
    if (cNoStr === raw) return true;
    return !Number.isNaN(rawNum) && Number.isFinite(rawNum) && Number(c?.no_konsep) === rawNum;
  });

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  if (videoSkuId) {
    const skuMatch = candidates.find((c: any) => Number(c?.sku_id) === Number(videoSkuId));
    if (skuMatch) return skuMatch;
  }

  // Fallback: utamakan konsep umum ("Semua Produk" / sku_id null), lalu urutan pertama
  return candidates.find((c: any) => !c?.sku_id) || candidates[0];
}

export function getConceptSelectValue(
  rawConceptValue: unknown,
  masterConcepts: any[],
  videoSkuId?: number | null
): string {
  const raw = String(rawConceptValue ?? '').trim();
  if (!raw || raw.includes('Auto-detected')) return '';
  const matched = resolveMasterConcept(raw, masterConcepts, videoSkuId);
  return matched ? getConceptOptionValue(matched) : raw;
}

export function doesVideoMatchConcept(
  rawConceptValue: unknown,
  targetConceptOrFilterValue: any,
  masterConcepts: any[],
  videoSkuId?: number | null
): boolean {
  const targetConcept =
    typeof targetConceptOrFilterValue === 'object' && targetConceptOrFilterValue !== null
      ? targetConceptOrFilterValue
      : resolveMasterConcept(targetConceptOrFilterValue, masterConcepts);

  const resolvedVideoConcept = resolveMasterConcept(rawConceptValue, masterConcepts, videoSkuId);
  if (!resolvedVideoConcept) {
    if (typeof targetConceptOrFilterValue === 'string') {
      return String(rawConceptValue ?? '') === targetConceptOrFilterValue;
    }
    return false;
  }

  if (!targetConcept) return false;

  if (resolvedVideoConcept.id && targetConcept.id) {
    return Number(resolvedVideoConcept.id) === Number(targetConcept.id);
  }
  return String(resolvedVideoConcept.no_konsep) === String(targetConcept.no_konsep);
}

export function getConceptOptionLabel(concept: any, skus?: any[]): string {
  const sku = Array.isArray(skus) ? skus.find((s: any) => Number(s?.id) === Number(concept?.sku_id)) : null;
  const productLabel = sku?.nama_produk || concept?.skus?.nama_produk || 'Semua Produk';
  return `No. ${concept?.no_konsep ?? '-'} - ${productLabel} - ${concept?.judul_konsep || 'Tanpa Judul'}`;
}
