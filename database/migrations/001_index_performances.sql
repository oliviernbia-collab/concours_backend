-- Migration 001 : index sur les requêtes les plus fréquentes (audit de performance)
-- Accélère : « mes résultats », « mes tentatives », la cloche des notifications et le journal d'audit.

CREATE INDEX idx_results_student ON results (student_id, exam_id);
CREATE INDEX idx_attempts_student ON attempts (student_id, status);
CREATE INDEX idx_notifications_recent ON notifications (user_id, created_at);
CREATE INDEX idx_audit_created ON audit_logs (created_at);
