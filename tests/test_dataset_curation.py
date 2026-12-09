"""Structured dataset curation, deterministic PDF quote verification, forward-fill, and CSV/XLSX export tests."""
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

try:
    import pymupdf
except ImportError:
    pymupdf = None

import backend as b


def synthetic_pdf_bytes():
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), 'Cohort Alpha enrolled 124 adult participants across three centers.')
    p1.insert_text((72, 110), 'Primary endpoint showed 18 percent reduction in recovery time.')
    p2 = doc.new_page()
    p2.insert_text((72, 72), 'Secondary follow up lasted 12 months with zero device failures.')
    data = doc.tobytes()
    doc.close()
    return data


class DatasetCurationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = b.Store(Path(self.tmp.name))
        self.ws = self.store.dispatch('POST', '/api/workspaces', {'title': 'Synthetic Curation Study'})['id']
        if pymupdf is not None:
            pdf_b64 = base64.b64encode(synthetic_pdf_bytes()).decode('ascii')
            imp = self.store.dispatch('POST', '/api/import', {
                'workspace_id': self.ws,
                'files': [{'name': 'alpha_study.pdf', 'data': pdf_b64}],
            })
            self.doc_id = imp['results'][0]['document']['id']
        else:
            p1_text = (
                'Cohort Alpha enrolled 124 adult participants across three centers.\n'
                'Primary endpoint showed 18 percent reduction in recovery time.'
            )
            txt_b64 = base64.b64encode(p1_text.encode('utf-8')).decode('ascii')
            imp = self.store.dispatch('POST', '/api/import', {
                'workspace_id': self.ws,
                'files': [{'name': 'alpha_study.txt', 'data': txt_b64}],
            })
            self.doc_id = imp['results'][0]['document']['id']
            with self.store.db:
                self.store.db.execute(
                    'INSERT INTO pages(document_id,page,text) VALUES(?,?,?)',
                    (self.doc_id, 2, 'Secondary follow up lasted 12 months with zero device failures.'),
                )

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_schema_typed_validation_quote_boxes_and_unverified_warning(self):
        state = self.store.dispatch('GET', f'/api/dataset?workspace_id={self.ws}')
        self.assertEqual(state['version'], 0)
        self.assertIn('clinical_surgical', state['presets'])

        # Save custom schema with typed columns and group_key
        schema = {
            'name': 'Synthetic outcomes',
            'description': 'Custom schema beyond 4 fixed columns',
            'columns': [
                {'key': 'cohort', 'label': 'Cohort', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': False, 'required': True, 'group_key': True},
                {'key': 'n_patients', 'label': 'Sample Size', 'type': 'number', 'unit': 'participants', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
                {'key': 'design', 'label': 'Design', 'type': 'enum', 'unit': '', 'allowed_values': ['RCT', 'Cohort'], 'require_quote': False, 'required': False, 'group_key': True},
                {'key': 'outcome', 'label': 'Outcome', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            ],
        }
        state = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': 0, 'schema': schema,
        })
        self.assertEqual(state['version'], 1)

        # Reject invalid typed number & enum
        with self.assertRaises(b.AppError):
            self.store.dispatch('POST', '/api/dataset/row', {
                'workspace_id': self.ws, 'expected_version': 1, 'document_id': self.doc_id,
                'values': {'cohort': 'Alpha', 'n_patients': 'not-a-number', 'design': 'Cohort', 'outcome': ''},
            })
        with self.assertRaises(b.AppError):
            self.store.dispatch('POST', '/api/dataset/row', {
                'workspace_id': self.ws, 'expected_version': 1, 'document_id': self.doc_id,
                'values': {'cohort': 'Alpha', 'n_patients': '124', 'design': 'InvalidEnum', 'outcome': ''},
            })

        # Save valid row with verbatim PDF quote (page 1), cross-page quote (page omitted -> found on page 2!), and unverified quote
        state = self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws,
            'expected_version': 1,
            'document_id': self.doc_id,
            'group_label': 'Table 1',
            'values': {'cohort': '=Cohort Alpha', 'n_patients': '124', 'design': 'Cohort', 'outcome': '18% reduction'},
            'provenance': {
                'n_patients': {'page': 1, 'quote': 'enrolled 124 adult participants'},
                'outcome': {'page': None, 'quote': 'zero device failures'},
                'cohort': {'page': 1, 'quote': 'this quote does not exist anywhere in the pdf'},
            },
        })
        self.assertEqual(state['version'], 2)
        row = state['rows'][0]
        prov_n = row['provenance']['n_patients']
        self.assertTrue(prov_n['verified'])
        self.assertEqual(prov_n['page'], 1)
        if pymupdf is not None:
            self.assertEqual(prov_n['match_mode'], 'exact_words')
            self.assertTrue(len(prov_n['rects']) >= 4)
        else:
            self.assertEqual(prov_n['match_mode'], 'text_whole_word')

        prov_out = row['provenance']['outcome']
        self.assertTrue(prov_out['verified'])
        self.assertEqual(prov_out['page'], 2)  # Automatically located on page 2!

        prov_bad = row['provenance']['cohort']
        self.assertFalse(prov_bad['verified'])
        self.assertIn('not found', prov_bad['warning'].lower())

        # Stale expected version returns 409
        with self.assertRaises(b.AppError) as ctx:
            self.store.dispatch('POST', '/api/dataset/row', {
                'workspace_id': self.ws, 'expected_version': 1, 'document_id': self.doc_id,
                'values': {'cohort': 'Beta'},
            })
        self.assertEqual(ctx.exception.status, 409)

    def test_grouped_forward_fill_and_formula_guarded_csv_xlsx_exports(self):
        state = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': 0, 'preset': 'clinical_surgical',
        })
        # Row 1 has group keys filled; Row 2 leaves intervention & comparator blank in same document/group
        state = self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws, 'expected_version': state['version'], 'document_id': self.doc_id,
            'group_label': 'Table 2',
            'values': {'cohort': '=HYPERLINK("bad")', 'sample_size': '124', 'intervention': 'Laparoscopic repair', 'comparator': 'Open repair', 'primary_outcome': '18% reduction'},
            'provenance': {'sample_size': {'page': 1, 'quote': '124 adult participants'}},
        })
        state = self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws, 'expected_version': state['version'], 'document_id': self.doc_id,
            'group_label': 'Table 2',
            'values': {'cohort': 'Subgroup B', 'sample_size': '62', 'intervention': '', 'comparator': '', 'primary_outcome': '12 months'},
        })
        # Preview forward-fill (non-mutating)
        preview = self.store.dispatch('POST', '/api/dataset/forward-fill', {
            'workspace_id': self.ws, 'apply': False,
        })
        self.assertFalse(preview['applied'])
        self.assertEqual(preview['count'], 2)
        filled_cols = {c['column'] for c in preview['changes']}
        self.assertEqual(filled_cols, {'intervention', 'comparator'})

        # Apply forward-fill (even when source group-key has no quote, carried provenance marker must be recorded)
        applied = self.store.dispatch('POST', '/api/dataset/forward-fill', {
            'workspace_id': self.ws, 'expected_version': state['version'], 'apply': True,
        })
        self.assertTrue(applied['applied'])
        self.assertEqual(applied['rows'][1]['values']['intervention'], 'Laparoscopic repair')
        self.assertEqual(applied['rows'][1]['values']['comparator'], 'Open repair')
        self.assertTrue(applied['rows'][1]['provenance']['intervention']['forward_filled'])
        self.assertEqual(applied['rows'][1]['provenance']['intervention']['match_mode'], 'forward_filled')
        self.assertEqual(applied['summary']['carried_cells'], 2)

        # Formula-guarded CSV export
        import csv as csv_mod
        csv_bytes, csv_mime, csv_name = self.store.file_response('/api/dataset/export', {'workspace_id': self.ws, 'format': 'csv'})
        self.assertIn('text/csv', csv_mime)
        self.assertTrue(csv_name.endswith('.csv'))
        csv_rows = list(csv_mod.reader(io.StringIO(csv_bytes.decode('utf-8-sig'))))
        self.assertEqual(csv_rows[1][4], '\'=HYPERLINK("bad")')
        self.assertEqual(csv_rows[2][6], 'Laparoscopic repair')

        # Native pure-stdlib XLSX export (2 sheets: Dataset + Provenance, valid XML, formula-guarded)
        xlsx_bytes, xlsx_mime, xlsx_name = self.store.file_response('/api/dataset/export', {'workspace_id': self.ws, 'format': 'xlsx'})
        self.assertIn('spreadsheetml', xlsx_mime)
        self.assertTrue(xlsx_name.endswith('.xlsx'))
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes)) as zf:
            names = set(zf.namelist())
            self.assertIn('xl/workbook.xml', names)
            self.assertIn('xl/worksheets/sheet1.xml', names)
            self.assertIn('xl/worksheets/sheet2.xml', names)
            wb = ET.fromstring(zf.read('xl/workbook.xml'))
            sheet_names = [el.attrib['name'] for el in wb.iter() if el.tag.endswith('sheet')]
            self.assertEqual(sheet_names, ['Dataset', 'Provenance'])
            s1_root = ET.fromstring(zf.read('xl/worksheets/sheet1.xml'))
            s1_texts = [el.text or '' for el in s1_root.iter() if el.tag.endswith('t')]
            # XLSX inline strings do not add a visible leading apostrophe (inlineStr is never evaluated as a formula)
            self.assertIn('=HYPERLINK("bad")', s1_texts)
            # Numeric column 'sample_size' exports as real numeric XLSX cells (t="n")
            num_cells = [el for el in s1_root.iter() if el.tag.endswith('c') and el.attrib.get('t') == 'n']
            num_vals = [el[0].text for el in num_cells if len(el)]
            self.assertIn('124', num_vals)
            self.assertIn('62', num_vals)
            s2_root = ET.fromstring(zf.read('xl/worksheets/sheet2.xml'))
            s2_texts = [el.text or '' for el in s2_root.iter() if el.tag.endswith('t')]
            self.assertIn('124 adult participants', s2_texts)

    def test_quote_verification_rejects_clinical_number_and_sign_mismatches(self):
        """Regression test for Opus 5.5 B1: never verify altered signs, doses, counts, or substrings."""
        import dataset_curation as dc
        if pymupdf is not None:
            doc = pymupdf.open()
            p1 = doc.new_page()
            p1.insert_text((72, 72), 'In 145 patients receiving 1.5 mg daily, the difference was insignificant (p > 0.05).')
            p1.insert_text((72, 100), 'Mean change was -2.3 points among 25 patients with post-')
            p1.insert_text((72, 120), 'operative monitoring completed at twelve months.')
            raw_pdf = doc.tobytes()
            doc.close()
            imp = self.store.dispatch('POST', '/api/import', {
                'workspace_id': self.ws,
                'files': [{'name': 'clinical_edge.pdf', 'data': base64.b64encode(raw_pdf).decode('ascii')}],
            })
        else:
            edge_text = (
                'In 145 patients receiving 1.5 mg daily, the difference was insignificant (p > 0.05).\n'
                'Mean change was -2.3 points among 25 patients with post-\n'
                'operative monitoring completed at twelve months.'
            )
            imp = self.store.dispatch('POST', '/api/import', {
                'workspace_id': self.ws,
                'files': [{'name': 'clinical_edge.txt', 'data': base64.b64encode(edge_text.encode('utf-8')).decode('ascii')}],
            })
        edge_doc = imp['results'][0]['document']['id']
        cur = dc.DatasetCuration(self.store)

        # All 6 false-positive proof pairs MUST fail verification
        for bad_quote in (
            'insignificant (p < 0.05)',
            'receiving 15 mg daily',
            'Mean change was 2.3 points',
            'In 45 patients receiving',
            'difference was significant (p > 0.05)',
            'among 5 patients with',
        ):
            res = cur.verify_quote(self.ws, edge_doc, 1, bad_quote)
            self.assertFalse(res['verified'], f'Quote must NOT verify: {bad_quote!r} (got {res})')

        # Too-short quotes (<3 words and <12 chars) must be refused safely
        short_res = cur.verify_quote(self.ws, edge_doc, 1, '145 patients')
        self.assertFalse(short_res['verified'])
        self.assertEqual(short_res['match_mode'], 'too_short')

        # Genuine exact quote and line-break hyphenated word MUST verify
        ok_exact = cur.verify_quote(self.ws, edge_doc, 1, 'Mean change was -2.3 points')
        self.assertTrue(ok_exact['verified'])
        self.assertEqual(ok_exact['match_mode'], 'exact_words' if pymupdf is not None else 'text_whole_word')
        if pymupdf is not None:
            ok_hyphen = cur.verify_quote(self.ws, edge_doc, 1, 'with postoperative monitoring completed')
            self.assertTrue(ok_hyphen['verified'])
            self.assertEqual(ok_hyphen['match_mode'], 'hyphen_wrapped')

        # Text-fallback whole-word check rejects substring matches ('5 patients' vs '25 patients')
        self.assertFalse(dc._match_whole_word_text('among 25 patients with follow-up', '5 patients'))
        self.assertFalse(dc._match_whole_word_text('was insignificant overall', 'significant'))
        self.assertFalse(dc._match_whole_word_text('change was -2.3 points', '2.3 points'))
        self.assertTrue(dc._match_whole_word_text('change was -2.3 points', '-2.3 points'))

    def test_formula_guard_preserves_signed_numbers_and_schema_impact_confirmation(self):
        import dataset_curation as dc
        self.assertEqual(dc.formula_guard('-0.32'), '-0.32')
        self.assertEqual(dc.formula_guard('+5'), '+5')
        self.assertEqual(dc.formula_guard('-'), '-')
        self.assertEqual(dc.formula_guard('=SUM(A1:A2)'), "'=SUM(A1:A2)")
        self.assertEqual(dc.formula_guard('-CMD()'), "'-CMD()")
        self.assertEqual(dc.formula_guard('@risk'), "'@risk")

        # Schema edit removing populated column asks for confirmation before pruning
        state = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': 0, 'preset': 'clinical_surgical',
        })
        state = self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws, 'expected_version': state['version'], 'document_id': self.doc_id,
            'values': {'cohort': 'Alpha', 'sample_size': '124'},
        })
        reduced_cols = [c for c in state['schema']['columns'] if c['key'] != 'sample_size']
        check = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': state['version'],
            'schema': {'name': 'Reduced', 'description': '', 'columns': reduced_cols},
        })
        self.assertTrue(check.get('impact_required'))
        self.assertEqual(check['impact']['removed_with_data'][0]['key'], 'sample_size')
        self.assertEqual(check['version'], state['version'])  # Not mutated yet!

        applied = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': state['version'],
            'schema': {'name': 'Reduced', 'description': '', 'columns': reduced_cols},
            'confirm_impact': True,
        })
        self.assertFalse(applied.get('impact_required', False))
        self.assertNotIn('sample_size', applied['rows'][0]['values'])

        # Blind-test regression (Sonnet F1 & U5): reject decimal comma '2,3', accept Unicode minus '−2.3' and thousands '1,250.5'
        self.assertEqual(dc._normalize_numeric_value('−2.3', 'Delta'), '-2.3')
        self.assertEqual(dc._normalize_numeric_value('1,250.5', 'Area'), '1250.5')
        with self.assertRaises(b.AppError) as comma_err:
            dc._normalize_numeric_value('2,3', 'Delta')
        self.assertIn('decimal point', str(comma_err.exception).lower())

        # Blind-test regression (Terra): XLSX styles.xml includes default Normal cellStyle
        xlsx_bytes, _, _ = self.store.file_response('/api/dataset/export', {'workspace_id': self.ws, 'format': 'xlsx'})
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes)) as zf:
            styles_xml = zf.read('xl/styles.xml').decode('utf-8')
            self.assertIn('<cellStyles count="1"><cellStyle name="Normal"', styles_xml)

    def test_backup_compatibility_and_restore_remapping(self):
        # Unused workspace omits optional 'dataset' key for rc.6/rc.7 backup compatibility
        raw_unused, _, _ = self.store._backup(self.ws)
        with zipfile.ZipFile(io.BytesIO(raw_unused)) as zf:
            manifest = json.loads(zf.read('manifest.json'))
        self.assertNotIn('dataset', manifest)
        self.assertNotIn('methods_audit', manifest)
        self.assertNotIn('venue_pack', manifest)

        # Used workspace preserves and remaps dataset on restore
        state = self.store.dispatch('POST', '/api/dataset/schema', {
            'workspace_id': self.ws, 'expected_version': 0, 'preset': 'evidence_synthesis',
        })
        self.store.dispatch('POST', '/api/dataset/row', {
            'workspace_id': self.ws, 'expected_version': state['version'], 'document_id': self.doc_id,
            'values': {'population': 'Adult cohort', 'study_design': 'RCT'},
            'provenance': {'population': {'page': 1, 'quote': '124 adult participants'}},
        })
        raw_used, _, _ = self.store._backup(self.ws)
        b64_zip = base64.b64encode(raw_used).decode('ascii')
        preview = self.store._restore({'data': b64_zip}, preview_only=True)
        self.assertTrue(preview['dataset_present'])
        self.assertEqual(preview['dataset_rows'], 1)
        restored = self.store._restore({'data': b64_zip}, preview_only=False)
        restored_ds = self.store.dispatch('GET', f'/api/dataset?workspace_id={restored["workspace_id"]}')
        self.assertEqual(len(restored_ds['rows']), 1)
        self.assertNotEqual(restored_ds['rows'][0]['document_id'], self.doc_id)
        self.assertTrue(restored_ds['rows'][0]['provenance']['population']['verified'])


if __name__ == '__main__':
    unittest.main()
