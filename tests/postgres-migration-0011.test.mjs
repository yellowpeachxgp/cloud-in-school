import test from "node:test";
import { verifyPostgresMigration } from "./helpers/postgres-migration.mjs";

test("PostgreSQL 迁移 0011：全链上行、回滚、重跑和两向中断保真", (t) => {
  const script = String.raw`
pg() {
  psql -X -h /tmp -U postgres -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose "$@"
}

assert_equal() {
  if [ "$1" != "$2" ]; then
    printf '%s\n' "$3" >&2
    exit 1
  fi
}

plugin_objects() {
  pg -Atc "SELECT relkind::text || ':' || relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'i') AND starts_with(relname, 'plugin_')
    ORDER BY relname"
}

snapshot_rows() {
  pg -At -v plugin_tables="$1" <<'SQL'
SELECT format(
  'SELECT %L, coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), ''[]''::jsonb) FROM public.%I AS t',
  tablename, tablename
)
FROM pg_tables
WHERE schemaname = 'public' AND starts_with(tablename, 'plugin_') = :'plugin_tables'::boolean
ORDER BY tablename
\gexec
SQL
}

assert_objects() {
  actual=$(plugin_objects)
  assert_equal "$actual" "$1" "$2"
}

assert_rows() {
  actual=$(snapshot_rows "$1")
  assert_equal "$actual" "$2" "$3"
}

expect_migration_failure() {
  failure_code=0
  failure=$(pg -f "$1" 2>&1) || failure_code=$?
  assert_equal "$failure_code" 3 "迁移没有因 SQL 错误中止：$1"
  if ! printf '%s\n' "$failure" | grep -Eq "ERROR: +$2:" ||
     ! printf '%s\n' "$failure" | grep -Fq "$3"; then
    printf '迁移未触发预期错误 %s（%s）\n' "$2" "$3" >&2
    exit 1
  fi
}

up=/migrations/0011_plugin_security_foundation.sql
down=/migrations/0011_plugin_security_foundation.down.sql
for migration in /migrations/000[1-9]_*.sql /migrations/0010_*.sql; do
  case "$migration" in *.down.sql) continue ;; esac
  pg -f "$migration"
done

# 用前序表中的全行数据做快照，覆盖旧插件登记、社群、投票、账本、设施、内容包和同步状态。
pg <<'SQL'
INSERT INTO cloud_users (id, display_name, status)
VALUES ('11111111-1111-4111-8111-111111111111', '迁移测试用户', 'ACTIVE');
INSERT INTO installed_plugins
  (plugin_id, format, version, publisher, lifecycle_state, manifest_json, previous_manifest_json, signature_base64, public_key_base64)
VALUES ('fixture.legacy', 'dis-extension/v2', '1.2.0', '旧发布者', 'ENABLED',
  '{"name":"升级前的扩展","version":"1.2.0"}', '{"version":"1.1.0"}', 'c2ln', 'cHVi');
INSERT INTO "groups" (group_id, school_id, type, name, status, created_by)
VALUES ('22222222-2222-4222-8222-222222222222', 'r03-school', 'study', '迁移测试小组', 'ACTIVE',
  '11111111-1111-4111-8111-111111111111');
INSERT INTO meeting_polls (poll_id, group_id, school_id, title, status, voting_deadline_at, created_by_member_id)
VALUES ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222',
  'r03-school', '迁移测试投票', 'OPEN', '2030-01-01T00:00:00Z', '44444444-4444-4444-8444-444444444444');
INSERT INTO ledger_entries
  (entry_id, group_id, school_id, entry_kind, title, amount_fen, paid_by_member_id, occurred_at, split_rule_json, created_by_member_id)
VALUES ('55555555-5555-4555-8555-555555555555', '22222222-2222-4222-8222-222222222222',
  'r03-school', 'EXPENSE', '迁移测试账目', 1837, '44444444-4444-4444-8444-444444444444',
  '2026-01-01T00:00:00Z', '{"type":"equal"}', '44444444-4444-4444-8444-444444444444');
INSERT INTO campus_graph_places (place_ref, school_id, campus_id, place_type, slug, source_ref)
VALUES ('r03-school/main/facility/library', 'r03-school', 'main', 'facility', 'library', 'fixture');
INSERT INTO content_pack_submissions
  (submission_id, status, artifact_format, kind, school_id, pack_id, version, artifact_sha256, artifact_size_bytes,
   artifact, contribution_reference, provenance_json, submitter_cloud_user_id)
VALUES ('66666666-6666-4666-8666-666666666666', 'PENDING_REVIEW', 'dis-datapack/v1', 'procedure-guide',
  'r03-school', 'r03-school.procedures', '1.0.0', repeat('a', 64), 2,
  decode('cafe', 'hex'), 'https://example.invalid/r03', '{"source":"fixture"}', '11111111-1111-4111-8111-111111111111');
INSERT INTO sync_user_states (cloud_user_id, latest_change_sequence, compaction_epoch)
VALUES ('11111111-1111-4111-8111-111111111111', 4, 2);
SQL
legacy_rows=$(snapshot_rows false)
assert_objects "" "上行前已存在 0011 的表或索引"

# 先建冲突表，让原始上行文件在已创建发布者、版本和索引后失败。
pg -c "CREATE TABLE plugin_installations (id UUID PRIMARY KEY)"
pg -c "INSERT INTO plugin_installations VALUES ('77777777-7777-4777-8777-777777777777')"
blocked_up_objects=$(plugin_objects)
blocked_up_rows=$(snapshot_rows true)
expect_migration_failure "$up" 42703 cloud_user_id
assert_objects "$blocked_up_objects" "上行失败后留下了部分表或索引"
assert_rows true "$blocked_up_rows" "上行失败改变了冲突表数据"
assert_rows false "$legacy_rows" "上行失败改变了前序数据"
pg -c "DROP TABLE plugin_installations"

pg -f "$up"
plugin_schema=$(plugin_objects)
expected_tables='plugin_cache_entries
plugin_installations
plugin_permission_grants
plugin_publishers
plugin_runtime_states
plugin_storage_entries
plugin_versions'
actual_tables=$(printf '%s\n' "$plugin_schema" | sed -n 's/^r://p')
assert_equal "$actual_tables" "$expected_tables" "0011 上行的表集合不匹配"
for index in plugin_installations_plugin_idx plugin_installations_scope_idx plugin_versions_publisher_idx; do
  if ! printf '%s\n' "$plugin_schema" | grep -Fxq "i:$index"; then
    printf '0011 上行缺少索引 %s\n' "$index" >&2
    exit 1
  fi
done
empty_plugin_rows=$(printf '%s\n' "$expected_tables" | sed 's/$/|[]/')
assert_rows true "$empty_plugin_rows" "首次上行的插件表应为空"
assert_rows false "$legacy_rows" "首次上行改变了前序数据"

pg <<'SQL'
INSERT INTO plugin_publishers (publisher_id, public_key_base64, owner_cloud_user_id)
VALUES ('fixture-publisher', 'cHVi', '11111111-1111-4111-8111-111111111111');
INSERT INTO plugin_versions
  (plugin_id, version, publisher_id, manifest_json, signature_base64, public_key_base64, artifact_payloads_json)
VALUES ('fixture.legacy', '2.0.0', 'fixture-publisher', '{"version":"2.0.0"}', 'c2ln', 'cHVi', '{"card":"fixture"}');
INSERT INTO plugin_installations
  (id, cloud_user_id, school_id, plugin_id, active_version, previous_version, status, granted_permissions_json)
VALUES ('88888888-8888-4888-8888-888888888888', '11111111-1111-4111-8111-111111111111',
  'r03-school', 'fixture.legacy', '2.0.0', '1.2.0', 'ENABLED', '["ui.card"]');
INSERT INTO plugin_permission_grants (installation_id, permission)
VALUES ('88888888-8888-4888-8888-888888888888', 'ui.card');
INSERT INTO plugin_storage_entries (id, installation_id, namespace, storage_key, value_json)
VALUES ('99999999-9999-4999-8999-999999999999', '88888888-8888-4888-8888-888888888888',
  'fixture', 'preferences', '{"enabled":true}');
INSERT INTO plugin_cache_entries (id, installation_id, namespace, cache_key, value_json, expires_at)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '88888888-8888-4888-8888-888888888888',
  'fixture', 'card', '{"title":"缓存卡片"}', '2030-01-01T00:00:00Z');
INSERT INTO plugin_runtime_states (plugin_id, failure_count, consecutive_failure_count, kill_switch, kill_switch_reason)
VALUES ('fixture.legacy', 7, 2, true, 'fixture');
SQL
plugin_rows=$(snapshot_rows true)
pg -f "$up"
assert_objects "$plugin_schema" "重复上行改变了插件表或索引"
assert_rows true "$plugin_rows" "重复上行改变了已有插件数据"
assert_rows false "$legacy_rows" "重复上行改变了前序数据"

# 回滚最后一步遇到依赖视图时，前六张表的删除也必须撤销。
pg -c "CREATE VIEW r03_keep_publishers AS SELECT publisher_id FROM plugin_publishers"
expect_migration_failure "$down" 2BP01 r03_keep_publishers
assert_objects "$plugin_schema" "回滚失败留下了部分删除的表或索引"
assert_rows true "$plugin_rows" "回滚失败改变了已有插件数据"
assert_rows false "$legacy_rows" "回滚失败改变了前序数据"
pg -c "DROP VIEW r03_keep_publishers"

for attempt in 1 2; do
  pg -f "$down"
  assert_objects "" "第 $attempt 次回滚后仍存在 0011 的表或索引"
  assert_rows false "$legacy_rows" "第 $attempt 次回滚改变了前序数据"
done
for attempt in 1 2; do
  pg -f "$up"
  assert_objects "$plugin_schema" "回滚后第 $attempt 次上行的表或索引不匹配"
  assert_rows true "$empty_plugin_rows" "回滚后第 $attempt 次上行的插件表应为空"
  assert_rows false "$legacy_rows" "回滚后第 $attempt 次上行改变了前序数据"
done
printf '%s\n' 'PG_MIGRATION_0011_VERIFIED_OK'
`;
  return verifyPostgresMigration(t, "0011", script);
});
