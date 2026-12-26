-- Kod grafiği kişiye özeldir (docs/CODE-GRAPH.md "Görünürlük"): her üyenin projede kendi aktif
-- grafiği olur, varsayılan olarak yalnız yükleyen görür; sahibi organizasyon üyelerine açabilir.

-- Yükleyeni silinmiş eski grafikler projeyi oluşturana geçer; o da yoksa sahipsiz grafik silinir.
UPDATE code_graph_snapshots s SET created_by = p.created_by
  FROM projects p WHERE p.id = s.project_id AND s.created_by IS NULL;
DELETE FROM code_graph_snapshots WHERE created_by IS NULL;

ALTER TABLE code_graph_active
  ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN shared  boolean NOT NULL DEFAULT false;
UPDATE code_graph_active a SET user_id = s.created_by FROM code_graph_snapshots s WHERE s.id = a.snapshot_id;
ALTER TABLE code_graph_active DROP CONSTRAINT code_graph_active_pkey;
ALTER TABLE code_graph_active ADD PRIMARY KEY (project_id, user_id);

-- Hesap silinince özel grafiği ve kaynak kodu da silinir (eskiden sahipsiz kalıyordu).
ALTER TABLE code_graph_snapshots DROP CONSTRAINT code_graph_snapshots_created_by_fkey;
ALTER TABLE code_graph_snapshots
  ADD CONSTRAINT code_graph_snapshots_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE code_graph_snapshots ALTER COLUMN created_by SET NOT NULL;
CREATE INDEX code_graph_snapshots_owner_idx ON code_graph_snapshots (created_by);
