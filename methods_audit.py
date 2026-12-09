"""4-Phase Clean-Room Methods & Stats Audit tracker stored in workspace settings.

Phases:
1. Main-Text-Only Gap Log (numbered MAIN-TEXT GAP entries)
2. Appendix / Supplement Resolution (resolved_in_appendix, main_vs_appendix_contradiction, still_underspecified)
3. Analytical / Edge-Case Verification (numerical/denominator/sensitivity checks)
4. Differential Audit against Production Code / Analysis (code_bug, paper_inaccuracy, undocumented_detail)
"""
from __future__ import annotations

import copy
import json

import backend as b


STATE_LIMIT = 4 * 1024 * 1024
ENTRY_LIMIT = 500
GAP_CATEGORIES = {
    'missing_equation', 'undefined_symbol', 'unspecified_domain',
    'missing_denominator', 'statistical_test', 'stopping_criteria',
    'hyperparameter_default', 'other',
}
RESOLUTION_STATUSES = {
    'unresolved', 'resolved_in_appendix',
    'main_vs_appendix_contradiction', 'still_underspecified',
}
EDGE_STATUSES = {'pending', 'passed', 'failed'}
DIFF_BUCKETS = {'code_bug', 'paper_inaccuracy', 'undocumented_detail'}
DIFF_PRIORITIES = {'A_before_experiments', 'B_before_submission', 'C_optional'}
DIFF_STATUSES = {'open', 'resolved'}


def _keys(value, allowed, label, required=()):
    if not isinstance(value, dict) or set(value) - allowed or set(required) - set(value):
        raise b.AppError(label + ' has missing or unsupported fields.')


def _integer(value, label, minimum=0, maximum=1_000_000):
    if type(value) is not int or not minimum <= value <= maximum:
        raise b.AppError(label + ' is outside its supported integer range.')
    return value


def _default(workspace_id):
    return {
        'schema_version': 1,
        'workspace_id': workspace_id,
        'version': 0,
        'gaps': [],
        'edge_checks': [],
        'code_diffs': [],
    }


def _validate_gap(entry, note_ids):
    fields = {
        'id', 'code', 'note_id', 'location', 'category', 'description',
        'essential_for_main_text', 'resolution_status', 'appendix_citation',
        'contradiction_main_quote', 'contradiction_appendix_quote',
        'archived', 'created_at', 'updated_at',
    }
    _keys(entry, fields, 'Methods gap entry', fields)
    b.identifier(entry['id'])
    b.text_value(entry['code'], 'Gap code', 32, False)
    if entry['note_id'] is not None:
        b.identifier(entry['note_id'])
        if entry['note_id'] not in note_ids:
            raise b.AppError('Methods gap references a missing draft.')
    b.text_value(entry['location'], 'Location', 240)
    if entry['category'] not in GAP_CATEGORIES:
        raise b.AppError('Unsupported methods gap category.')
    b.text_value(entry['description'], 'Gap description', 4000, False)
    if type(entry['essential_for_main_text']) is not bool or type(entry['archived']) is not bool:
        raise b.AppError('Boolean gap flags must be true or false.')
    if entry['resolution_status'] not in RESOLUTION_STATUSES:
        raise b.AppError('Unsupported gap resolution status.')
    b.text_value(entry['appendix_citation'], 'Appendix citation', 400)
    b.text_value(entry['contradiction_main_quote'], 'Main-text quote', 4000)
    b.text_value(entry['contradiction_appendix_quote'], 'Appendix quote', 4000)
    b.text_value(entry['created_at'], 'Created date', 100, False)
    b.text_value(entry['updated_at'], 'Updated date', 100, False)


def _validate_edge(entry, note_ids):
    fields = {'id', 'note_id', 'target_formula', 'test_case', 'expected', 'observed', 'status', 'notes', 'archived', 'created_at', 'updated_at'}
    _keys(entry, fields, 'Edge-case check', fields)
    b.identifier(entry['id'])
    if entry['note_id'] is not None:
        b.identifier(entry['note_id'])
        if entry['note_id'] not in note_ids:
            raise b.AppError('Edge-case check references a missing draft.')
    b.text_value(entry['target_formula'], 'Target formula or rule', 400, False)
    b.text_value(entry['test_case'], 'Edge test case', 1000, False)
    b.text_value(entry['expected'], 'Expected result', 1000)
    b.text_value(entry['observed'], 'Observed result', 1000)
    if entry['status'] not in EDGE_STATUSES:
        raise b.AppError('Choose pending, passed or failed for edge-case status.')
    b.text_value(entry['notes'], 'Edge-case notes', 4000)
    if type(entry['archived']) is not bool:
        raise b.AppError('Archived must be true or false.')
    b.text_value(entry['created_at'], 'Created date', 100, False)
    b.text_value(entry['updated_at'], 'Updated date', 100, False)


def _validate_diff(entry, note_ids):
    fields = {'id', 'note_id', 'location', 'bucket', 'priority', 'description', 'status', 'archived', 'created_at', 'updated_at'}
    _keys(entry, fields, 'Code differential entry', fields)
    b.identifier(entry['id'])
    if entry['note_id'] is not None:
        b.identifier(entry['note_id'])
        if entry['note_id'] not in note_ids:
            raise b.AppError('Code diff entry references a missing draft.')
    b.text_value(entry['location'], 'Code/manuscript location', 400)
    if entry['bucket'] not in DIFF_BUCKETS:
        raise b.AppError('Choose code_bug, paper_inaccuracy or undocumented_detail.')
    if entry['priority'] not in DIFF_PRIORITIES:
        raise b.AppError('Choose A_before_experiments, B_before_submission or C_optional.')
    b.text_value(entry['description'], 'Discrepancy description', 4000, False)
    if entry['status'] not in DIFF_STATUSES:
        raise b.AppError('Choose open or resolved.')
    if type(entry['archived']) is not bool:
        raise b.AppError('Archived must be true or false.')
    b.text_value(entry['created_at'], 'Created date', 100, False)
    b.text_value(entry['updated_at'], 'Updated date', 100, False)


def validate_backup(state, workspace_id, notes):
    if state is None:
        return _default(workspace_id)
    fields = {'schema_version', 'workspace_id', 'version', 'gaps', 'edge_checks', 'code_diffs'}
    _keys(state, fields, 'Methods audit state', fields)
    if type(state['schema_version']) is not int or state['schema_version'] != 1 or state['workspace_id'] != workspace_id:
        raise b.AppError('Backup methods audit schema or workspace is invalid.')
    _integer(state['version'], 'Methods audit version')
    note_ids = {n['id'] for n in notes}
    for key, validator in (('gaps', _validate_gap), ('edge_checks', _validate_edge), ('code_diffs', _validate_diff)):
        items = state[key]
        if not isinstance(items, list) or len(items) > ENTRY_LIMIT:
            raise b.AppError(f'Methods audit supports at most {ENTRY_LIMIT} entries per phase.', 413)
        seen = set()
        for item in items:
            validator(item, note_ids)
            if item['id'] in seen:
                raise b.AppError('Duplicate methods audit entry identity.')
            seen.add(item['id'])
    if len(json.dumps(state, ensure_ascii=False).encode('utf-8')) > STATE_LIMIT:
        raise b.AppError('Methods audit state exceeds its 4 MB limit.', 413)
    return copy.deepcopy(state)


def remap_backup(state, workspace_id, mapping):
    result = copy.deepcopy(state)
    result['workspace_id'] = workspace_id
    for key in ('gaps', 'edge_checks', 'code_diffs'):
        for item in result[key]:
            item['id'] = b.new_id()
            if item['note_id'] is not None:
                item['note_id'] = mapping[item['note_id']]
    return result


class MethodsAudit:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def supports(method, route):
        return (
            (method == 'GET' and route == '/api/methods-audit')
            or (method == 'POST' and route in {
                '/api/methods-audit/gap',
                '/api/methods-audit/edge-check',
                '/api/methods-audit/code-diff',
                '/api/methods-audit/export',
            })
        )

    @staticmethod
    def key(workspace_id):
        return 'methods_audit:v1:' + workspace_id

    def _notes(self, workspace_id):
        return [dict(r) for r in self.store.db.execute('SELECT id, title FROM notes WHERE workspace_id=?', (workspace_id,))]

    def load(self, workspace_id):
        self.store._workspace(workspace_id)
        row = self.store.db.execute('SELECT value FROM settings WHERE key=?', (self.key(workspace_id),)).fetchone()
        if row is None:
            return _default(workspace_id)
        return validate_backup(json.loads(row[0]), workspace_id, self._notes(workspace_id))

    def save(self, state):
        validated = validate_backup(state, state['workspace_id'], self._notes(state['workspace_id']))
        self.store.db.execute(
            'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
            (self.key(validated['workspace_id']), json.dumps(validated, ensure_ascii=False)),
        )

    def public(self, state):
        gaps = [g for g in state['gaps'] if not g['archived']]
        edges = [e for e in state['edge_checks'] if not e['archived']]
        diffs = [d for d in state['code_diffs'] if not d['archived']]
        return {
            **copy.deepcopy(state),
            'summary': {
                'gaps_total': len(gaps),
                'gaps_unresolved': sum(g['resolution_status'] in {'unresolved', 'still_underspecified'} for g in gaps),
                'gaps_contradictions': sum(g['resolution_status'] == 'main_vs_appendix_contradiction' for g in gaps),
                'gaps_essential_for_main': sum(g['essential_for_main_text'] for g in gaps),
                'edge_checks_total': len(edges),
                'edge_checks_failed': sum(e['status'] == 'failed' for e in edges),
                'edge_checks_passed': sum(e['status'] == 'passed' for e in edges),
                'code_diffs_open': sum(d['status'] == 'open' for d in diffs),
                'code_diffs_priority_a': sum(d['status'] == 'open' and d['priority'] == 'A_before_experiments' for d in diffs),
                'code_diffs_priority_b': sum(d['status'] == 'open' and d['priority'] == 'B_before_submission' for d in diffs),
            },
            'notice': 'Manual 4-phase clean-room methods & statistics audit log. Records human/reviewed checks only.',
        }

    def export_markdown(self, state):
        status_labels = {
            'unresolved': 'Unresolved',
            'resolved_in_appendix': 'Resolved in appendix',
            'main_vs_appendix_contradiction': 'Main vs appendix contradiction',
            'still_underspecified': 'Still underspecified',
        }
        cat_labels = {
            'missing_denominator': 'Missing denominator',
            'statistical_test': 'Statistical test / assumption',
            'missing_equation': 'Missing equation',
            'undefined_symbol': 'Undefined symbol',
            'unspecified_domain': 'Unspecified domain',
            'stopping_criteria': 'Stopping / exclusion rule',
            'hyperparameter_default': 'Default parameter',
            'other': 'Other',
        }
        prio_labels = {
            'A_before_experiments': 'Priority A — Fix before final experiments',
            'B_before_submission': 'Priority B — Fix before submission',
            'C_optional': 'Priority C — Optional',
        }
        bucket_labels = {
            'code_bug': 'Code bug',
            'paper_inaccuracy': 'Paper inaccuracy',
            'undocumented_detail': 'Undocumented detail',
        }
        edge_labels = {'pending': 'Pending', 'passed': 'Passed', 'failed': 'Failed'}
        diff_status_labels = {'open': 'Open', 'resolved': 'Resolved'}
        notes = {n['id']: n['title'] for n in self._notes(state['workspace_id'])}
        lines = ['# 4-Phase Clean-Room Methods & Statistics Audit', '', f'Record version: {state["version"]}', '']
        lines.extend(['## Phase 1 & 2 — Main-Text Gap Log & Appendix Resolution', ''])
        gaps = [g for g in state['gaps'] if not g['archived']]
        if not gaps:
            lines.append('No main-text gaps recorded.')
        for g in gaps:
            res_lbl = status_labels.get(g['resolution_status'], g['resolution_status'])
            cat_lbl = cat_labels.get(g['category'], g['category'])
            lines.append(f'- **{g["code"]}** [{res_lbl}] ({cat_lbl})' + (' · Must move to main text' if g['essential_for_main_text'] else ''))
            if g['note_id'] and g['note_id'] in notes:
                lines.append(f'  - Draft: {notes[g["note_id"]]}')
            if g['location']:
                lines.append(f'  - Location: {g["location"]}')
            lines.append(f'  - Description: {g["description"]}')
            if g['appendix_citation']:
                lines.append(f'  - Appendix citation: {g["appendix_citation"]}')
            if g['resolution_status'] == 'main_vs_appendix_contradiction':
                lines.append(f'  - Main quote: {g["contradiction_main_quote"]}')
                lines.append(f'  - Appendix quote: {g["contradiction_appendix_quote"]}')
        lines.extend(['', '## Phase 3 — Analytical & Edge-Case Verification', ''])
        edges = [e for e in state['edge_checks'] if not e['archived']]
        if not edges:
            lines.append('No edge-case checks recorded.')
        for e in edges:
            e_lbl = edge_labels.get(e['status'], e['status'])
            lines.append(f'- **[{e_lbl}]** {e["target_formula"]} — Test: {e["test_case"]}')
            if e['expected'] or e['observed']:
                lines.append(f'  - Expected: {e["expected"] or "—"} | Observed: {e["observed"] or "—"}')
            if e['notes']:
                lines.append(f'  - Notes: {e["notes"]}')
        lines.extend(['', '## Phase 4 — Differential Audit Against Code / Analysis', ''])
        diffs = [d for d in state['code_diffs'] if not d['archived']]
        if not diffs:
            lines.append('No code/analysis discrepancies recorded.')
        for d in diffs:
            p_lbl = prio_labels.get(d['priority'], d['priority'])
            b_lbl = bucket_labels.get(d['bucket'], d['bucket'])
            s_lbl = diff_status_labels.get(d['status'], d['status'])
            lines.append(f'- **[{p_lbl} · {b_lbl} · {s_lbl}]** {d["location"] or "Unspecified location"}: {d["description"]}')
        return {'filename': 'methods-clean-room-audit.md', 'content': '\n'.join(lines) + '\n', 'version': state['version']}

    def dispatch(self, method, route, payload):
        if method == 'GET':
            _keys(payload, {'workspace_id'}, 'Methods audit request', {'workspace_id'})
            return self.public(self.load(payload['workspace_id']))

        workspace_id = payload.get('workspace_id')
        b.identifier(workspace_id)
        state = self.load(workspace_id)
        if route == '/api/methods-audit/export':
            _keys(payload, {'workspace_id'}, 'Methods audit export', {'workspace_id'})
            return self.export_markdown(state)

        _integer(payload.get('expected_version'), 'Expected methods audit version')
        if payload['expected_version'] != state['version']:
            raise b.AppError('Methods audit changed in another window. Refresh before saving.', 409)
        note_ids = {n['id'] for n in self._notes(workspace_id)}
        stamp = b.now()

        if route == '/api/methods-audit/gap':
            allowed = {
                'workspace_id', 'expected_version', 'id', 'note_id', 'location', 'category',
                'description', 'essential_for_main_text', 'resolution_status',
                'appendix_citation', 'contradiction_main_quote', 'contradiction_appendix_quote', 'archived',
            }
            _keys(payload, allowed, 'Methods gap write', {'workspace_id', 'expected_version'})
            if payload.get('id'):
                b.identifier(payload['id'])
                item = next((g for g in state['gaps'] if g['id'] == payload['id']), None)
                if item is None:
                    raise b.AppError('Methods gap entry not found.', 404)
                for field in allowed - {'workspace_id', 'expected_version', 'id'}:
                    if field in payload:
                        item[field] = payload[field]
                item['updated_at'] = stamp
                _validate_gap(item, note_ids)
            else:
                if len(state['gaps']) >= ENTRY_LIMIT:
                    raise b.AppError(f'Methods audit supports at most {ENTRY_LIMIT} gaps.', 413)
                code = f'GAP-{len(state["gaps"]) + 1:02d}'
                item = {
                    'id': b.new_id(),
                    'code': code,
                    'note_id': payload.get('note_id'),
                    'location': payload.get('location', ''),
                    'category': payload.get('category', 'other'),
                    'description': payload.get('description', ''),
                    'essential_for_main_text': bool(payload.get('essential_for_main_text', False)),
                    'resolution_status': payload.get('resolution_status', 'unresolved'),
                    'appendix_citation': payload.get('appendix_citation', ''),
                    'contradiction_main_quote': payload.get('contradiction_main_quote', ''),
                    'contradiction_appendix_quote': payload.get('contradiction_appendix_quote', ''),
                    'archived': bool(payload.get('archived', False)),
                    'created_at': stamp,
                    'updated_at': stamp,
                }
                _validate_gap(item, note_ids)
                state['gaps'].append(item)

        elif route == '/api/methods-audit/edge-check':
            allowed = {'workspace_id', 'expected_version', 'id', 'note_id', 'target_formula', 'test_case', 'expected', 'observed', 'status', 'notes', 'archived'}
            _keys(payload, allowed, 'Edge-case check write', {'workspace_id', 'expected_version'})
            if payload.get('id'):
                b.identifier(payload['id'])
                item = next((e for e in state['edge_checks'] if e['id'] == payload['id']), None)
                if item is None:
                    raise b.AppError('Edge-case check not found.', 404)
                for field in allowed - {'workspace_id', 'expected_version', 'id'}:
                    if field in payload:
                        item[field] = payload[field]
                item['updated_at'] = stamp
                _validate_edge(item, note_ids)
            else:
                if len(state['edge_checks']) >= ENTRY_LIMIT:
                    raise b.AppError(f'Methods audit supports at most {ENTRY_LIMIT} edge checks.', 413)
                item = {
                    'id': b.new_id(),
                    'note_id': payload.get('note_id'),
                    'target_formula': payload.get('target_formula', ''),
                    'test_case': payload.get('test_case', ''),
                    'expected': payload.get('expected', ''),
                    'observed': payload.get('observed', ''),
                    'status': payload.get('status', 'pending'),
                    'notes': payload.get('notes', ''),
                    'archived': bool(payload.get('archived', False)),
                    'created_at': stamp,
                    'updated_at': stamp,
                }
                _validate_edge(item, note_ids)
                state['edge_checks'].append(item)

        elif route == '/api/methods-audit/code-diff':
            allowed = {'workspace_id', 'expected_version', 'id', 'note_id', 'location', 'bucket', 'priority', 'description', 'status', 'archived'}
            _keys(payload, allowed, 'Code diff write', {'workspace_id', 'expected_version'})
            if payload.get('id'):
                b.identifier(payload['id'])
                item = next((d for d in state['code_diffs'] if d['id'] == payload['id']), None)
                if item is None:
                    raise b.AppError('Code diff entry not found.', 404)
                for field in allowed - {'workspace_id', 'expected_version', 'id'}:
                    if field in payload:
                        item[field] = payload[field]
                item['updated_at'] = stamp
                _validate_diff(item, note_ids)
            else:
                if len(state['code_diffs']) >= ENTRY_LIMIT:
                    raise b.AppError(f'Methods audit supports at most {ENTRY_LIMIT} code diff entries.', 413)
                item = {
                    'id': b.new_id(),
                    'note_id': payload.get('note_id'),
                    'location': payload.get('location', ''),
                    'bucket': payload.get('bucket', 'paper_inaccuracy'),
                    'priority': payload.get('priority', 'B_before_submission'),
                    'description': payload.get('description', ''),
                    'status': payload.get('status', 'open'),
                    'archived': bool(payload.get('archived', False)),
                    'created_at': stamp,
                    'updated_at': stamp,
                }
                _validate_diff(item, note_ids)
                state['code_diffs'].append(item)
        else:
            raise b.AppError('Methods audit operation unavailable.', 404)

        state['version'] += 1
        with self.store.db:
            self.save(state)
        return self.public(state)
