-- Aynı sahibin aynı projeye birebir aynı içeriği iki kez kaydetmesini engeller
-- (ör. save_memory ile aynı kararın tekrar kaydı). org_id de anahtardadır: projesiz kayıtlar
-- farklı organizasyonlarda çakışmasın. Konuşma mesajları hariç: "evet", "devam et"
-- gibi kısa mesajlar farklı oturumlarda meşru olarak tekrarlanır; onlar sourceRef ile tekilleşir
-- ve bağlam paketlenirken birebir aynı içerik zaten bir kez yazılır.

-- Var olan tekrarlar: en eskisi kalır, diğerleri yumuşak silinir (benzersiz indeks kurulabilsin).
UPDATE memories m
   SET deleted_at = now()
  FROM (
    SELECT id, row_number() OVER (
             PARTITION BY owner_user_id, org_id,
                          coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
                          content_hash
             ORDER BY created_at, id) AS n
      FROM memories
     WHERE deleted_at IS NULL AND kind <> 'message'
  ) d
 WHERE m.id = d.id AND d.n > 1;

CREATE UNIQUE INDEX memories_owner_project_hash_uniq
  ON memories (owner_user_id, org_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), content_hash)
  WHERE deleted_at IS NULL AND kind <> 'message';
