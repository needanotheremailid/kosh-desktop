"""Local-only Venue & Reviewer Pack stored in workspace settings.

Tracks Primary Target Venue + 2 Sequential Fallback Venues, rubric notes, EIC
preferences, AI-disclosure policy (strictly local-only; zero cloud AI detector
uploads), repeat-author Venue/Reviewer Profile tags on imported papers, and
read-only adversarial reviewer critique prompt preparation for explicit consent.
"""
from __future__ import annotations

import copy
import json
import re

import backend as b


STATE_LIMIT = 4 * 1024 * 1024
PROFILE_LIMIT = 200
REJECTION_VISIBILITY = {'private', 'public', 'unknown'}
PROFILE_ROLES = {'repeat_author', 'editor', 'area_chair', 'key_lineage'}
MARKER_DOC_RE = re.compile(r'\[\[(?:source|reference):([a-f0-9]{32})(?::\d+)?\]\]')


def _keys(value, allowed, label, required=()):
    if not isinstance(value, dict) or set(value) - allowed or set(required) - set(value):
        raise b.AppError(label + ' has missing or unsupported fields.')


def _integer(value, label, minimum=0, maximum=1_000_000):
    if type(value) is not int or not minimum <= value <= maximum:
        raise b.AppError(label + ' is outside its supported integer range.')
    return value


def _empty_venue():
    return {
        'name': '',
        'tier_note': '',
        'submission_url': '',
        'public_rejection_visibility': 'unknown',
        'rubric_notes': '',
        'eic_preferences': '',
        'ai_disclosure_policy': '',
        'appendix_policy': '',
        'word_limit': '',
        'notes': '',
    }


def _default(workspace_id):
    return {
        'schema_version': 1,
        'workspace_id': workspace_id,
        'version': 0,
        'primary_venue': _empty_venue(),
        'fallback_venues': [_empty_venue(), _empty_venue()],
        'reviewer_profiles': [],
    }


def _validate_venue(venue, label='Venue'):
    fields = set(_empty_venue())
    _keys(venue, fields, label)
    merged = {**_empty_venue(), **venue}
    b.text_value(merged['name'], label + ' name', 200)
    b.text_value(merged['tier_note'], label + ' tier/fit note', 300)
    b.text_value(merged['submission_url'], label + ' URL', 500)
    if merged['public_rejection_visibility'] not in REJECTION_VISIBILITY:
        raise b.AppError('Choose private, public or unknown for rejection visibility.')
    b.text_value(merged['rubric_notes'], label + ' rubric notes', 12_000)
    b.text_value(merged['eic_preferences'], label + ' EIC / editor preferences', 6000)
    b.text_value(merged['ai_disclosure_policy'], label + ' AI disclosure policy', 4000)
    b.text_value(merged['appendix_policy'], label + ' appendix/supplement policy', 4000)
    b.text_value(merged['word_limit'], label + ' word limit', 120)
    b.text_value(merged['notes'], label + ' notes', 6000)
    return merged


def _validate_profile(profile, doc_ids):
    fields = {'id', 'document_id', 'author_name', 'venue_name', 'role', 'key_expectations', 'must_cite', 'notes', 'archived', 'created_at', 'updated_at'}
    _keys(profile, fields, 'Reviewer profile', fields)
    b.identifier(profile['id'])
    b.identifier(profile['document_id'])
    if profile['document_id'] not in doc_ids:
        raise b.AppError('Reviewer profile references a missing source.')
    b.text_value(profile['author_name'], 'Author / reviewer name', 200, False)
    b.text_value(profile['venue_name'], 'Venue name', 200)
    if profile['role'] not in PROFILE_ROLES:
        raise b.AppError('Choose repeat_author, editor, area_chair or key_lineage.')
    b.text_value(profile['key_expectations'], 'Key expectations', 4000)
    if type(profile['must_cite']) is not bool or type(profile['archived']) is not bool:
        raise b.AppError('Boolean profile flags must be true or false.')
    b.text_value(profile['notes'], 'Profile notes', 4000)
    b.text_value(profile['created_at'], 'Created date', 100, False)
    b.text_value(profile['updated_at'], 'Updated date', 100, False)


def validate_backup(state, workspace_id, documents):
    if state is None:
        return _default(workspace_id)
    fields = {'schema_version', 'workspace_id', 'version', 'primary_venue', 'fallback_venues', 'reviewer_profiles'}
    _keys(state, fields, 'Venue pack state', fields)
    if type(state['schema_version']) is not int or state['schema_version'] != 1 or state['workspace_id'] != workspace_id:
        raise b.AppError('Backup venue pack schema or workspace is invalid.')
    _integer(state['version'], 'Venue pack version')
    primary = _validate_venue(state['primary_venue'], 'Primary venue')
    fallbacks = state['fallback_venues']
    if not isinstance(fallbacks, list) or len(fallbacks) > 2:
        raise b.AppError('Venue pack supports up to 2 sequential fallback venues.')
    clean_fallbacks = [_validate_venue(v, f'Fallback venue {i + 1}') for i, v in enumerate(fallbacks)]
    while len(clean_fallbacks) < 2:
        clean_fallbacks.append(_empty_venue())
    profiles = state['reviewer_profiles']
    if not isinstance(profiles, list) or len(profiles) > PROFILE_LIMIT:
        raise b.AppError(f'Venue pack supports at most {PROFILE_LIMIT} reviewer profiles.', 413)
    doc_ids = {d['id'] for d in documents}
    seen = set()
    for p in profiles:
        _validate_profile(p, doc_ids)
        if p['id'] in seen:
            raise b.AppError('Duplicate reviewer profile identity.')
        seen.add(p['id'])
    result = {
        'schema_version': 1,
        'workspace_id': workspace_id,
        'version': state['version'],
        'primary_venue': primary,
        'fallback_venues': clean_fallbacks,
        'reviewer_profiles': copy.deepcopy(profiles),
    }
    if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > STATE_LIMIT:
        raise b.AppError('Venue pack state exceeds its 4 MB limit.', 413)
    return result


def remap_backup(state, workspace_id, mapping):
    result = copy.deepcopy(state)
    result['workspace_id'] = workspace_id
    for profile in result['reviewer_profiles']:
        profile['id'] = b.new_id()
        profile['document_id'] = mapping[profile['document_id']]
    return result


class VenuePack:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def supports(method, route):
        return (
            (method == 'GET' and route == '/api/venue-pack')
            or (method == 'POST' and route in {
                '/api/venue-pack/venues',
                '/api/venue-pack/profile',
                '/api/venue-pack/critique-preview',
            })
        )

    @staticmethod
    def key(workspace_id):
        return 'venue_pack:v1:' + workspace_id

    def _documents(self, workspace_id):
        return [dict(r) for r in self.store.db.execute('SELECT id, name, metadata, archived FROM documents WHERE workspace_id=?', (workspace_id,))]

    def load(self, workspace_id):
        self.store._workspace(workspace_id)
        row = self.store.db.execute('SELECT value FROM settings WHERE key=?', (self.key(workspace_id),)).fetchone()
        if row is None:
            return _default(workspace_id)
        return validate_backup(json.loads(row[0]), workspace_id, self._documents(workspace_id))

    def save(self, state):
        validated = validate_backup(state, state['workspace_id'], self._documents(state['workspace_id']))
        self.store.db.execute(
            'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
            (self.key(validated['workspace_id']), json.dumps(validated, ensure_ascii=False)),
        )

    def public(self, state, note_id=None):
        docs = {d['id']: d for d in self._documents(state['workspace_id'])}
        cited_ids = set()
        note_title = ''
        if note_id:
            b.identifier(note_id)
            row = self.store.db.execute('SELECT title, body FROM notes WHERE id=? AND workspace_id=?', (note_id, state['workspace_id'])).fetchone()
            if row:
                note_title = row['title']
                cited_ids = set(MARKER_DOC_RE.findall(row['body'] or ''))
        active_profiles = []
        must_cite_total = 0
        must_cite_covered = 0
        for p in state['reviewer_profiles']:
            doc = docs.get(p['document_id'])
            meta = json.loads(doc['metadata']) if doc else {}
            cited = p['document_id'] in cited_ids if note_id else None
            if not p['archived'] and p['must_cite']:
                must_cite_total += 1
                if cited:
                    must_cite_covered += 1
            active_profiles.append({
                **p,
                'source_title': meta.get('title') or (doc['name'] if doc else 'Source unavailable'),
                'cited_in_draft': cited,
            })
        return {
            **copy.deepcopy(state),
            'reviewer_profiles': active_profiles,
            'coverage': {
                'note_id': note_id,
                'note_title': note_title,
                'must_cite_total': must_cite_total,
                'must_cite_covered': must_cite_covered,
                'must_cite_missing': max(0, must_cite_total - must_cite_covered),
            },
            'notice': 'Venue targets, policies and reviewer profiles stay strictly local on this computer. No manuscript is sent to any cloud AI detector.',
        }

    def build_critique_preview(self, state, payload):
        _keys(payload, {'workspace_id', 'note_id', 'profile_id', 'mode'}, 'Critique preview request', {'workspace_id', 'note_id'})
        mode = payload.get('mode', 'adversarial')
        if mode not in {'adversarial', 'profile_emulation'}:
            raise b.AppError('Choose adversarial or profile_emulation critique mode.')
        note = self.store.db.execute(
            'SELECT * FROM notes WHERE id=? AND workspace_id=?',
            (b.identifier(payload['note_id']), state['workspace_id']),
        ).fetchone()
        if note is None:
            raise b.AppError('Saved draft not found in this workspace.', 404)
        profile = None
        if payload.get('profile_id'):
            b.identifier(payload['profile_id'])
            profile = next((p for p in state['reviewer_profiles'] if p['id'] == payload['profile_id'] and not p['archived']), None)
            if profile is None:
                raise b.AppError('Reviewer profile not found in this workspace.', 404)

        venue = state['primary_venue']
        parts = [
            'Read-only peer-review critique request. Do NOT rewrite the manuscript. Report specific points of attack, missing controls/denominators, rubric gaps, and concrete remedies.',
        ]
        if venue['name']:
            parts.append(f'TARGET VENUE: {venue["name"]} (Rejection visibility: {venue["public_rejection_visibility"]})')
        if venue['rubric_notes']:
            parts.append('VENUE SCORING RUBRIC:\n' + venue['rubric_notes'][:2000])
        if venue['eic_preferences']:
            parts.append('EDITOR / EIC PREFERENCES:\n' + venue['eic_preferences'][:1200])
        if venue['appendix_policy']:
            parts.append('APPENDIX / SUPPLEMENT POLICY:\n' + venue['appendix_policy'][:800])
        if profile:
            parts.append(
                f'REVIEWER PROFILE ({profile["role"]}): {profile["author_name"]}'
                + (f' · {profile["venue_name"]}' if profile['venue_name'] else '')
                + (f'\nKey expectations: {profile["key_expectations"][:1200]}' if profile['key_expectations'] else '')
            )
        if mode == 'adversarial':
            parts.append(
                'TASK: Act as a rigorous, adversarial peer reviewer for this venue. List (1) fatal methodological/statistical flaws, '
                '(2) likely reviewer objections ranked by severity, (3) missing comparisons or limitations, and (4) concrete pre-submission remedies.'
            )
        else:
            parts.append(
                'TASK: Evaluate how strongly this draft satisfies the venue rubric and the profiled reviewer\'s methodological standards. '
                'Identify missing ablations, subgroup checks, or lineage citations and rank concrete fixes.'
            )
        question = '\n\n'.join(parts)
        if len(question) > 3900:
            question = question[:3897] + '...'
        return {
            'workspace_id': state['workspace_id'],
            'note_id': note['id'],
            'note_version': note['version'],
            'note_title': note['title'],
            'mode': mode,
            'profile_id': profile['id'] if profile else None,
            'document_ids': [profile['document_id']] if profile else [],
            'question': question,
            'sent': False,
            'notice': 'Prepared locally only. Nothing has been sent. Review this prompt in Agent assistance and explicitly tick consent if you choose to send it to an installed provider.',
        }

    def dispatch(self, method, route, payload):
        if method == 'GET':
            _keys(payload, {'workspace_id', 'note_id'}, 'Venue pack request', {'workspace_id'})
            state = self.load(payload['workspace_id'])
            return self.public(state, payload.get('note_id') or None)

        workspace_id = payload.get('workspace_id')
        b.identifier(workspace_id)
        state = self.load(workspace_id)
        if route == '/api/venue-pack/critique-preview':
            return self.build_critique_preview(state, payload)

        _integer(payload.get('expected_version'), 'Expected venue pack version')
        if payload['expected_version'] != state['version']:
            raise b.AppError('Venue pack changed in another window. Refresh before saving.', 409)
        doc_ids = {d['id'] for d in self._documents(workspace_id)}
        stamp = b.now()

        if route == '/api/venue-pack/venues':
            _keys(payload, {'workspace_id', 'expected_version', 'primary_venue', 'fallback_venues'},
                  'Venue save', {'workspace_id', 'expected_version', 'primary_venue'})
            state['primary_venue'] = _validate_venue(payload['primary_venue'], 'Primary venue')
            if 'fallback_venues' in payload:
                fallbacks = payload['fallback_venues']
                if not isinstance(fallbacks, list) or len(fallbacks) > 2:
                    raise b.AppError('Venue pack supports up to 2 sequential fallback venues.')
                clean = [_validate_venue(v, f'Fallback venue {i + 1}') for i, v in enumerate(fallbacks)]
                while len(clean) < 2:
                    clean.append(_empty_venue())
                state['fallback_venues'] = clean
        elif route == '/api/venue-pack/profile':
            allowed = {'workspace_id', 'expected_version', 'id', 'document_id', 'author_name', 'venue_name', 'role', 'key_expectations', 'must_cite', 'notes', 'archived'}
            _keys(payload, allowed, 'Reviewer profile save', {'workspace_id', 'expected_version'})
            if payload.get('id'):
                b.identifier(payload['id'])
                item = next((p for p in state['reviewer_profiles'] if p['id'] == payload['id']), None)
                if item is None:
                    raise b.AppError('Reviewer profile not found.', 404)
                for field in allowed - {'workspace_id', 'expected_version', 'id'}:
                    if field in payload:
                        item[field] = payload[field]
                item['updated_at'] = stamp
                _validate_profile(item, doc_ids)
            else:
                if len(state['reviewer_profiles']) >= PROFILE_LIMIT:
                    raise b.AppError(f'Venue pack supports at most {PROFILE_LIMIT} reviewer profiles.', 413)
                item = {
                    'id': b.new_id(),
                    'document_id': payload.get('document_id'),
                    'author_name': payload.get('author_name', ''),
                    'venue_name': payload.get('venue_name', ''),
                    'role': payload.get('role', 'repeat_author'),
                    'key_expectations': payload.get('key_expectations', ''),
                    'must_cite': payload.get('must_cite', True),
                    'notes': payload.get('notes', ''),
                    'archived': payload.get('archived', False),
                    'created_at': stamp,
                    'updated_at': stamp,
                }
                _validate_profile(item, doc_ids)
                state['reviewer_profiles'].append(item)
        else:
            raise b.AppError('Venue pack operation unavailable.', 404)

        state['version'] += 1
        with self.store.db:
            self.save(state)
        return self.public(state)
