"""Tests for 6-category writing audit, 4-phase methods audit, venue pack, and new MCP tools."""
import base64
import json
from pathlib import Path
import tempfile
import unittest

import backend as b
import mcp_server


class ResearchUpgradesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = b.Store(Path(self.tmp.name))
        self.ws = self.store.dispatch('POST', '/api/workspaces', {'title': 'Synthetic Verification Study'})['id']
        txt = base64.b64encode(b'Synthetic reference study reporting recovery outcomes across 120 cases.').decode('ascii')
        imp = self.store.dispatch('POST', '/api/import', {
            'workspace_id': self.ws,
            'files': [{'name': 'ref_smith.txt', 'data': txt}],
        })
        self.doc_id = imp['results'][0]['document']['id']

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_six_category_writing_audit_clean_language_and_citation_bridge_are_read_only(self):
        draft_body = (
            '# Results\n\n'
            'The post-operative course was tracked carefully, and postoperative recovery was rapid.\n'
            'We used QWER scoring and internal_metric_v2 without defining them.\n'
            'Overall improvement reached 42.5% with p = 0.02.\n'
            'This groundbreaking study delves into a game-changer approach; studies show strong efficacy.\n'
            'Further details are described in Supplementary Table S1.\n'
            'Per Decision D12 and Review Code R2 from commit 1a2b3c4d, Stage 3 was applied.\n'
            f'Prior cohort evidence showed stable recovery [[source:{self.doc_id}:1]].\n\n'
            '![](kosh-asset:fake)\n\n'
            '| Group | Value |\n'
            '| --- | --- |\n'
            '| A | 42 |\n'
        )
        note = self.store.dispatch('POST', '/api/notes', {
            'workspace_id': self.ws, 'title': 'Draft Manuscript', 'body': draft_body,
        })
        result = self.store.dispatch('POST', '/api/writing-audit', {
            'workspace_id': self.ws, 'note_id': note['id'], 'version': note['version'],
        })
        self.assertTrue(result['read_only'])
        cats = result['counts']['by_category']
        self.assertGreaterEqual(cats['terminology_drift'], 1)
        self.assertGreaterEqual(cats['undefined_jargon'], 2)  # QWER + internal_metric_v2
        self.assertGreaterEqual(cats['unexplained_metrics'], 1)
        self.assertGreaterEqual(cats['register_and_ai_tells'], 3)
        self.assertGreaterEqual(cats['caption_table_legend'], 1)
        self.assertGreaterEqual(cats['main_text_self_sufficiency'], 1)
        self.assertGreaterEqual(len(result['glossary']), 1)
        self.assertGreaterEqual(result['counts']['clean_language_flags'], 3)  # D12, R2, commit, Stage 3

        # Citation-to-claim bridge starts unlinked, then becomes linked once a reading claim is saved
        self.assertEqual(result['citation_coverage']['total_citations'], 1)
        self.assertEqual(result['citation_coverage']['unlinked_count'], 1)

        reading = self.store.dispatch('GET', f'/api/reading?workspace_id={self.ws}')
        self.store.dispatch('POST', '/api/reading/claim', {
            'workspace_id': self.ws,
            'expected_version': reading['version'],
            'note_id': note['id'],
            'note_version': note['version'],
            'claim_anchor': f'Prior cohort evidence showed stable recovery [[source:{self.doc_id}:1]].',
            'status': 'attached',
            'document_id': self.doc_id,
            'page': 1,
            'excerpt': 'recovery outcomes across 120 cases',
        })
        after = self.store.dispatch('POST', '/api/writing-audit', {
            'workspace_id': self.ws, 'note_id': note['id'], 'version': note['version'],
        })
        self.assertEqual(after['citation_coverage']['linked_count'], 1)
        self.assertEqual(after['citation_coverage']['unlinked_count'], 0)

        # Verify read-only: draft body and version are completely untouched
        saved_note = self.store.db.execute('SELECT body, version FROM notes WHERE id=?', (note['id'],)).fetchone()
        self.assertEqual(saved_note['body'], draft_body)
        self.assertEqual(saved_note['version'], note['version'])

    def test_four_phase_methods_audit_tracker_export_and_backup_restore(self):
        note = self.store.dispatch('POST', '/api/notes', {
            'workspace_id': self.ws, 'title': 'Methods Draft', 'body': '# Methods\n\nLogistic regression model.',
        })
        st = self.store.dispatch('GET', f'/api/methods-audit?workspace_id={self.ws}')
        self.assertEqual(st['version'], 0)

        st = self.store.dispatch('POST', '/api/methods-audit/gap', {
            'workspace_id': self.ws, 'expected_version': 0, 'note_id': note['id'],
            'location': 'Methods §2.1', 'category': 'missing_denominator',
            'description': 'Excluded cases count omitted before percentage calculation.',
            'essential_for_main_text': True,
        })
        gap_id = st['gaps'][0]['id']
        self.assertEqual(st['gaps'][0]['code'], 'GAP-01')

        # Phase 2 resolution
        st = self.store.dispatch('POST', '/api/methods-audit/gap', {
            'workspace_id': self.ws, 'expected_version': st['version'], 'id': gap_id,
            'resolution_status': 'resolved_in_appendix', 'appendix_citation': 'Supplement S1',
        })
        # Phase 3 edge check
        st = self.store.dispatch('POST', '/api/methods-audit/edge-check', {
            'workspace_id': self.ws, 'expected_version': st['version'], 'note_id': note['id'],
            'target_formula': 'Odds ratio', 'test_case': 'Zero events in control',
            'expected': 'Haldane correction', 'observed': 'Haldane correction', 'status': 'passed',
        })
        # Phase 4 code diff
        st = self.store.dispatch('POST', '/api/methods-audit/code-diff', {
            'workspace_id': self.ws, 'expected_version': st['version'], 'note_id': note['id'],
            'location': 'analysis.py:44', 'bucket': 'paper_inaccuracy',
            'priority': 'B_before_submission', 'description': 'Text says two-sided alpha 0.01; script uses 0.05.',
        })
        self.assertEqual(st['summary']['edge_checks_passed'], 1)
        self.assertEqual(st['summary']['code_diffs_priority_b'], 1)

        exported = self.store.dispatch('POST', '/api/methods-audit/export', {'workspace_id': self.ws})
        self.assertIn('GAP-01', exported['content'])
        self.assertIn('Paper inaccuracy', exported['content'])

        # Backup/restore preserves and remaps note_id
        raw, _, _ = self.store._backup(self.ws)
        restored = self.store._restore({'data': base64.b64encode(raw).decode('ascii')})
        restored_ma = self.store.dispatch('GET', f'/api/methods-audit?workspace_id={restored["workspace_id"]}')
        self.assertEqual(len(restored_ma['gaps']), 1)
        self.assertEqual(len(restored_ma['edge_checks']), 1)
        self.assertEqual(len(restored_ma['code_diffs']), 1)
        self.assertNotEqual(restored_ma['gaps'][0]['note_id'], note['id'])

    def test_venue_pack_profiles_coverage_critique_preview_and_backup(self):
        note = self.store.dispatch('POST', '/api/notes', {
            'workspace_id': self.ws, 'title': 'Submission Draft',
            'body': f'Introduction citing key lineage [[reference:{self.doc_id}]].',
        })
        vp = self.store.dispatch('POST', '/api/venue-pack/venues', {
            'workspace_id': self.ws,
            'expected_version': 0,
            'primary_venue': {
                'name': 'Annals of Synthetic Surgery',
                'public_rejection_visibility': 'private',
                'rubric_notes': 'Requires prospective protocol and exact denominators.',
                'eic_preferences': 'Concise limitations section.',
                'ai_disclosure_policy': 'Declare AI prose assistance in acknowledgements.',
            },
            'fallback_venues': [
                {'name': 'Journal of Surgical Methods', 'public_rejection_visibility': 'private'},
                {'name': 'Open Surgical Reports', 'public_rejection_visibility': 'public'},
            ],
        })
        self.assertEqual(vp['version'], 1)
        self.assertEqual(vp['primary_venue']['name'], 'Annals of Synthetic Surgery')
        self.assertEqual(len(vp['fallback_venues']), 2)

        vp = self.store.dispatch('POST', '/api/venue-pack/profile', {
            'workspace_id': self.ws,
            'expected_version': vp['version'],
            'document_id': self.doc_id,
            'author_name': 'Smith J.',
            'venue_name': 'Annals of Synthetic Surgery',
            'role': 'repeat_author',
            'key_expectations': 'Always expects sensitivity analysis for missing follow-up.',
            'must_cite': True,
        })
        checked = self.store.dispatch('GET', f'/api/venue-pack?workspace_id={self.ws}&note_id={note["id"]}')
        self.assertEqual(checked['coverage']['must_cite_total'], 1)
        self.assertEqual(checked['coverage']['must_cite_covered'], 1)
        self.assertTrue(checked['reviewer_profiles'][0]['cited_in_draft'])

        preview = self.store.dispatch('POST', '/api/venue-pack/critique-preview', {
            'workspace_id': self.ws, 'note_id': note['id'],
            'profile_id': vp['reviewer_profiles'][0]['id'], 'mode': 'adversarial',
        })
        self.assertFalse(preview['sent'])
        self.assertIn('Annals of Synthetic Surgery', preview['question'])
        self.assertIn('Smith J.', preview['question'])

        # Backup/restore remaps reviewer profile document_id
        raw, _, _ = self.store._backup(self.ws)
        restored = self.store._restore({'data': base64.b64encode(raw).decode('ascii')})
        restored_vp = self.store.dispatch('GET', f'/api/venue-pack?workspace_id={restored["workspace_id"]}')
        self.assertEqual(restored_vp['primary_venue']['name'], 'Annals of Synthetic Surgery')
        self.assertEqual(len(restored_vp['reviewer_profiles']), 1)
        self.assertNotEqual(restored_vp['reviewer_profiles'][0]['document_id'], self.doc_id)

        # Strict boolean validation rejects string 'false' for must_cite
        with self.assertRaises(b.AppError):
            self.store.dispatch('POST', '/api/venue-pack/profile', {
                'workspace_id': self.ws,
                'expected_version': vp['version'],
                'document_id': self.doc_id,
                'author_name': 'Bad Bool',
                'must_cite': 'false',
            })

        # Order-independent hyphenation drift check ('longterm' appearing before 'long-term')
        hyph_note = self.store.dispatch('POST', '/api/notes', {
            'workspace_id': self.ws,
            'title': 'Hyphen order test',
            'body': 'Patients had longterm follow-up in year one. Later we assessed long-term durability.',
        })
        hyph_res = self.store.dispatch('POST', '/api/writing-audit', {
            'workspace_id': self.ws, 'note_id': hyph_note['id'], 'version': hyph_note['version'],
        })
        self.assertFalse(hyph_res['counts']['truncated'])
        self.assertTrue(any('longterm' in g['retired'] or g['preferred'] == 'longterm' for g in hyph_res['glossary']))

        # Blind-test regressions (Sol):
        # 1) Citation right after a period attaches to preceding sentence (matching Claim Review)
        # 2) Multi-code clean-language flags both Stage 3 and D12 on the same line
        # 3) 1:1 hyphenation tie prefers unhyphenated 'retrospective' over 'retro-spective'
        sol_note = self.store.dispatch('POST', '/api/notes', {
            'workspace_id': self.ws,
            'title': 'Blind regression check',
            'body': (
                f'Retention averaged 68 percent across events. [[reference:{self.doc_id}]] Next sentence starts here.\n'
                'This retro-spective review compared retrospective records. See Stage 3 and D12.'
            ),
        })
        reading_state = self.store.dispatch('GET', f'/api/reading?workspace_id={self.ws}')
        self.store.dispatch('POST', '/api/reading/claim', {
            'workspace_id': self.ws,
            'expected_version': reading_state['version'],
            'note_id': sol_note['id'],
            'note_version': sol_note['version'],
            'claim_anchor': 'Retention averaged 68 percent across events.',
            'status': 'attached',
            'document_id': self.doc_id,
            'page': 1,
            'excerpt': 'Synthetic reference study',
        })
        sol_audit = self.store.dispatch('POST', '/api/writing-audit', {
            'workspace_id': self.ws, 'note_id': sol_note['id'], 'version': sol_note['version'],
        })
        self.assertEqual(sol_audit['citation_coverage']['linked_count'], 1)
        clean_quotes = {item['quote'] for item in sol_audit['clean_public_language']}
        self.assertIn('Stage 3', clean_quotes)
        self.assertIn('D12', clean_quotes)
        retro = next((g for g in sol_audit['glossary'] if 'retrospective' in g['counts']), None)
        self.assertIsNotNone(retro)
        self.assertEqual(retro['preferred'], 'retrospective')

        # Methods export uses human-readable labels instead of raw snake_case enum codes
        ma = self.store.dispatch('GET', f'/api/methods-audit?workspace_id={self.ws}')
        ma = self.store.dispatch('POST', '/api/methods-audit/gap', {
            'workspace_id': self.ws, 'expected_version': ma['version'],
            'category': 'missing_denominator', 'description': 'Denominator omitted',
            'resolution_status': 'resolved_in_appendix',
        })
        md_out = self.store.dispatch('POST', '/api/methods-audit/export', {'workspace_id': self.ws})
        self.assertIn('Resolved in appendix', md_out['content'])
        self.assertIn('Missing denominator', md_out['content'])

        # Synthesise overview and comparison reflect structured dataset rows (Terra regression)
        ds = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': 0, 'preset': 'clinical_surgical',
        })
        self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws, 'expected_version': ds['version'], 'document_id': self.doc_id,
            'values': {'cohort': 'Site A', 'sample_size': '42'},
        })
        synth_ov = self.store.dispatch('GET', f'/api/research/overview?workspace_id={self.ws}')
        self.assertEqual(synth_ov['sources'][0]['structured_rows'], 1)
        synth_cmp = self.store.dispatch('POST', '/api/research/comparison', {
            'workspace_id': self.ws, 'document_ids': [self.doc_id],
        })
        self.assertEqual(synth_cmp['structured_rows'], 1)
        self.assertIn('Structured dataset rows', synth_cmp['markdown'])

    def test_mcp_routes_for_new_tools(self):
        calls = []

        class FakeClient:
            token = 'tok_secret_synthetic_0000'
            def verify(self): return {'ready': True}
            def request(self, path, body=None, binary=False):
                calls.append((path, body, binary))
                return (b'csv-data', 'text/csv') if binary else {'ok': True}
            def redacted(self, value): return str(value).replace(self.token, '[redacted]')

        srv = mcp_server.Server(client=FakeClient())
        self.assertFalse(srv.call('kosh_dataset_state', {'workspace': 'w'})['isError'])
        self.assertEqual(calls[-1], ('/api/dataset?workspace_id=w', None, False))
        self.assertFalse(srv.call('kosh_writing_audit', {'workspace': 'w', 'note': 'n', 'version': 2})['isError'])
        self.assertEqual(calls[-1], ('/api/writing-audit', {'workspace_id': 'w', 'note_id': 'n', 'version': 2}, False))
        self.assertFalse(srv.call('kosh_methods_audit_state', {'workspace': 'w'})['isError'])
        self.assertEqual(calls[-1], ('/api/methods-audit?workspace_id=w', None, False))
        self.assertFalse(srv.call('kosh_venue_pack_state', {'workspace': 'w', 'note': 'n'})['isError'])
        self.assertEqual(calls[-1], ('/api/venue-pack?workspace_id=w&note_id=n', None, False))


if __name__ == '__main__':
    unittest.main()
