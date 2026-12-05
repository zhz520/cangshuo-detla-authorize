export function ensureSmsRecordsIndex(db) {
  db.exec('CREATE INDEX IF NOT EXISTS idx_sms_records_instance_time ON sms_requests(instance_id, created_at DESC, id DESC)')
}
