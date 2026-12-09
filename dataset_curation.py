"""Structured workspace dataset curation with deterministic PDF quote verification.

Stored in the existing SQLite `settings` table (`dataset:v1:<workspace_id>`) so
schema v1 stays unchanged. Pure stdlib CSV and OOXML XLSX exports (no new deps).
"""
from __future__ import annotations

import copy
import csv
import io
import json
import math
import re
import unicodedata
import zipfile
from xml.sax.saxutils import escape as xml_escape

import backend as b
from reading import Reading


STATE_LIMIT = 4 * 1024 * 1024
COLUMN_LIMIT = 50
ROW_LIMIT = 2000
HISTORY_LIMIT = 50
COLUMN_TYPES = {'text', 'number', 'enum', 'boolean', 'date'}
KEY_PATTERN = re.compile(r'^[a-z][a-z0-9_]{0,47}$')
DATE_PATTERN = re.compile(r'^\d{4}(?:-\d{2}(?:-\d{2})?)?$')
NUMBER_PATTERN = re.compile(r'^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$')
THOUSANDS_NUMBER_PATTERN = re.compile(r'^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$')


def _normalize_numeric_value(raw_text, field_label='Numeric field'):
    """Validate and normalize numeric text, accepting Unicode minus and standard thousands commas while rejecting decimal commas like '2,3'."""
    text = re.sub(r'[\u2212\u2010-\u2015]', '-', str(raw_text or '').strip())
    compact = text.replace(' ', '')
    if not compact:
        return ''
    if NUMBER_PATTERN.fullmatch(compact):
        return compact
    if THOUSANDS_NUMBER_PATTERN.fullmatch(compact):
        return compact.replace(',', '')
    if ',' in compact and re.fullmatch(r'[+-]?\d+,\d+', compact):
        raise b.AppError(f'Field "{field_label}" expects a decimal point (e.g. {compact.replace(",", ".")}) rather than a decimal comma (got "{text[:40]}").')
    raise b.AppError(f'Field "{field_label}" expects a number (got "{text[:40]}").')

PRESETS = {
    'clinical_surgical': {
        'label': 'Clinical / Surgical Study Extraction',
        'description': 'Cohort, sample size, intervention, comparator, primary outcome, follow-up, effect metric, and complications.',
        'columns': [
            {'key': 'cohort', 'label': 'Study / Cohort', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': False, 'required': True, 'group_key': True},
            {'key': 'sample_size', 'label': 'Sample Size (N)', 'type': 'number', 'unit': 'patients', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'intervention', 'label': 'Intervention / Exposure', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': True},
            {'key': 'comparator', 'label': 'Comparator', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': False, 'required': False, 'group_key': True},
            {'key': 'primary_outcome', 'label': 'Primary Outcome', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'effect_metric', 'label': 'Effect Size / Metric', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'follow_up', 'label': 'Follow-up Duration', 'type': 'text', 'unit': 'months', 'allowed_values': [], 'require_quote': False, 'required': False, 'group_key': False},
            {'key': 'complications', 'label': 'Complications / Notes', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': False, 'required': False, 'group_key': False},
        ],
    },
    'evidence_synthesis': {
        'label': 'Systematic Review & Risk of Bias',
        'description': 'PICO fields with study design and controlled risk-of-bias rating.',
        'columns': [
            {'key': 'population', 'label': 'Population', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': True, 'group_key': True},
            {'key': 'study_design', 'label': 'Study Design', 'type': 'enum', 'unit': '', 'allowed_values': ['RCT', 'Prospective Cohort', 'Retrospective Cohort', 'Case-Control', 'Cross-Sectional', 'Case Series', 'Other'], 'require_quote': True, 'required': False, 'group_key': True},
            {'key': 'intervention', 'label': 'Intervention', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'outcome', 'label': 'Outcome Measure', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'estimate', 'label': 'Reported Estimate', 'type': 'text', 'unit': '', 'allowed_values': [], 'require_quote': True, 'required': False, 'group_key': False},
            {'key': 'risk_of_bias', 'label': 'Risk of Bias', 'type': 'enum', 'unit': '', 'allowed_values': ['Low', 'Some concerns', 'High', 'Unclear'], 'require_quote': False, 'required': False, 'group_key': False},
        ],
    },
}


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
        'schema': {'name': 'Structured dataset', 'description': '', 'columns': []},
        'rows': [],
    }


MIN_QUOTE_WORDS = 3
MIN_QUOTE_CHARS = 12
TEXT_BOUNDARY_CHARS = r'A-Za-z0-9.<>=±+\-%≤≥'


def _normalize_match_text(text):
    value = unicodedata.normalize('NFKC', str(text or ''))
    value = value.replace('\u00ad', '')
    value = re.sub(r'[\u2010-\u2015\u2212]', '-', value)
    value = re.sub(r'[\u2018\u2019]', "'", value)
    value = re.sub(r'[\u201c\u201d]', '"', value)
    return ' '.join(value.split()).casefold()


def _match_tokens(text):
    norm = _normalize_match_text(text)
    return [tok for tok in norm.split(' ') if tok]


def _quote_too_short(quote):
    norm = _normalize_match_text(quote)
    tokens = [tok for tok in norm.split(' ') if tok]
    compact = re.sub(r'\s+', '', norm)
    return len(tokens) < MIN_QUOTE_WORDS and len(compact) < MIN_QUOTE_CHARS


def _strip_outer_delimiters(token):
    """Strip outer wrappers/sentence punctuation while preserving signs, decimals, and comparators."""
    val = re.sub(r'^[(\[{"\']+', '', token)
    val = re.sub(r'[)\]}"\',;:]+$', '', val)
    # Strip trailing sentence period only (never internal decimals like 1.5 or leading .05)
    if val.endswith('.') and len(val) > 1 and not val.endswith('..'):
        val = val[:-1]
    return val


def _match_whole_word_text(page_text, quote):
    """Match normalized quote in normalized page text on strict word/numeric/operator boundaries."""
    norm_quote = _normalize_match_text(quote)
    norm_page = _normalize_match_text(page_text)
    if not norm_quote or not norm_page:
        return False
    # Left boundary rejects any adjacent word/digit/decimal/operator; right boundary allows a trailing sentence period
    # ('.' not followed by a digit) while still blocking decimal continuations like '1' inside '1.5'.
    right_chars = TEXT_BOUNDARY_CHARS.replace('.', '')
    pattern = (
        r'(?<![' + TEXT_BOUNDARY_CHARS + r'])'
        + re.escape(norm_quote)
        + r'(?![' + right_chars + r']|\.\d)'
    )
    return re.search(pattern, norm_page) is not None


def _build_hyphen_merged_words(words, norm_words):
    """Merge alphabetic line-break hyphenation pairs (e.g. 'post-' + 'operative') while tracking source indices."""
    merged = []
    i = 0
    count = len(words)
    while i < count:
        cur = _strip_outer_delimiters(norm_words[i])
        if (
            i + 1 < count
            and re.fullmatch(r'[a-z]{2,}-', cur)
            and re.match(r'^[a-z]{2,}', _strip_outer_delimiters(norm_words[i + 1]))
        ):
            nxt = _strip_outer_delimiters(norm_words[i + 1])
            merged.append({
                'forms': {cur[:-1] + nxt, cur + nxt},
                'indices': [words[i]['index'], words[i + 1]['index']],
                'rects': [list(words[i]['rect']), list(words[i + 1]['rect'])],
            })
            i += 2
            continue
        merged.append({
            'forms': {cur},
            'indices': [words[i]['index']],
            'rects': [list(words[i]['rect'])],
        })
        i += 1
    return merged


def _find_word_span(words, quote):
    """Find verbatim quote in PDF word list, returning (word_indices, rects, match_mode) or None."""
    target = _match_tokens(quote)
    if not target or not words:
        return None
    norm_words = [_normalize_match_text(w['text']) for w in words]
    n = len(target)
    # Pass 1: exact normalized token match (preserves every digit, sign, decimal, operator)
    for start in range(len(norm_words) - n + 1):
        if norm_words[start:start + n] == target:
            matched = words[start:start + n]
            return [w['index'] for w in matched], [list(w['rect']) for w in matched], 'exact_words'
    # Pass 2: strip outer wrappers/sentence punctuation only (never signs, decimals, comparators)
    delim_target = [_strip_outer_delimiters(t) for t in target]
    if all(delim_target):
        delim_words = [_strip_outer_delimiters(w) for w in norm_words]
        for start in range(len(delim_words) - n + 1):
            if delim_words[start:start + n] == delim_target:
                matched = words[start:start + n]
                return [w['index'] for w in matched], [list(w['rect']) for w in matched], 'delim_words'
        # Pass 3: whole-word line-break hyphenation ONLY (e.g. 'post-' + 'operative')
        merged = _build_hyphen_merged_words(words, norm_words)
        if len(merged) >= n:
            for start in range(len(merged) - n + 1):
                if all(delim_target[offset] in merged[start + offset]['forms'] for offset in range(n)):
                    indices = []
                    rects = []
                    for offset in range(n):
                        indices.extend(merged[start + offset]['indices'])
                        rects.extend(merged[start + offset]['rects'])
                    return indices, rects, 'hyphen_wrapped'
    return None


def _validate_column(column):
    allowed = {'key', 'label', 'type', 'unit', 'allowed_values', 'require_quote', 'required', 'group_key'}
    _keys(column, allowed, 'Dataset column', {'key', 'label', 'type'})
    key = column['key']
    if not isinstance(key, str) or not KEY_PATTERN.fullmatch(key):
        raise b.AppError('Column key must start with a lowercase letter and use lowercase letters, digits or underscores (max 48).')
    label = b.text_value(column['label'], 'Column label', 120, False).strip()
    col_type = column['type']
    if not isinstance(col_type, str) or col_type not in COLUMN_TYPES:
        raise b.AppError('Column type must be text, number, enum, boolean or date.')
    unit = b.text_value(column.get('unit', ''), 'Column unit', 60).strip()
    allowed_values = column.get('allowed_values', [])
    if not isinstance(allowed_values, list) or len(allowed_values) > 100:
        raise b.AppError('Controlled values must be a list of at most 100 strings.')
    clean_values = []
    for item in allowed_values:
        val = b.text_value(item, 'Controlled value', 120, False).strip()
        if val not in clean_values:
            clean_values.append(val)
    if col_type == 'enum' and not clean_values:
        raise b.AppError(f'Enum column "{label}" requires at least one controlled value.')
    for flag in ('require_quote', 'required', 'group_key'):
        if flag in column and type(column[flag]) is not bool:
            raise b.AppError(f'Column {flag} must be true or false.')
    return {
        'key': key,
        'label': label,
        'type': col_type,
        'unit': unit,
        'allowed_values': clean_values if col_type == 'enum' else [],
        'require_quote': bool(column.get('require_quote', False)),
        'required': bool(column.get('required', False)),
        'group_key': bool(column.get('group_key', False)),
    }


def _validate_schema(schema):
    _keys(schema, {'name', 'description', 'columns'}, 'Dataset schema', {'columns'})
    name = b.text_value(schema.get('name', 'Structured dataset'), 'Schema name', 160, False).strip()
    description = b.text_value(schema.get('description', ''), 'Schema description', 2000).strip()
    cols = schema['columns']
    if not isinstance(cols, list) or len(cols) > COLUMN_LIMIT:
        raise b.AppError(f'Dataset schema supports at most {COLUMN_LIMIT} columns.')
    seen = set()
    clean = []
    for col in cols:
        validated = _validate_column(col)
        if validated['key'] in seen:
            raise b.AppError('Duplicate column key: ' + validated['key'])
        seen.add(validated['key'])
        clean.append(validated)
    return {'name': name, 'description': description, 'columns': clean}


def _validate_typed_value(column, value):
    text = b.text_value(value, column['label'], 8000).strip()
    if not text:
        if column['required']:
            raise b.AppError(f'Required field "{column["label"]}" cannot be empty.')
        return ''
    col_type = column['type']
    if col_type == 'number':
        return _normalize_numeric_value(text, column['label'])
    elif col_type == 'enum':
        if text not in column['allowed_values']:
            raise b.AppError(f'Field "{column["label"]}" must be one of: {", ".join(column["allowed_values"])}.')
    elif col_type == 'boolean':
        if text.casefold() not in {'true', 'false', 'yes', 'no', '1', '0'}:
            raise b.AppError(f'Field "{column["label"]}" expects true/false or yes/no.')
    elif col_type == 'date':
        if not DATE_PATTERN.fullmatch(text):
            raise b.AppError(f'Field "{column["label"]}" expects YYYY, YYYY-MM, or YYYY-MM-DD.')
    return text


def _validate_provenance_entry(entry):
    allowed = {'page', 'quote', 'verified', 'word_indices', 'rects', 'match_mode', 'warning', 'forward_filled', 'source_row_id'}
    _keys(entry, allowed, 'Cell provenance')
    page = entry.get('page')
    if page is not None:
        _integer(page, 'Provenance page', 1, b.PAGE_LIMIT)
    quote = b.text_value(entry.get('quote', ''), 'Provenance quote', b.CITATION_EXCERPT_LIMIT)
    verified = entry.get('verified', False)
    if type(verified) is not bool:
        raise b.AppError('Provenance verified flag must be true or false.')
    indices = entry.get('word_indices', [])
    if not isinstance(indices, list) or len(indices) > 2000 or any(type(i) is not int or not 0 <= i < 20000 for i in indices):
        raise b.AppError('Provenance word indices are invalid.')
    rects = entry.get('rects', [])
    if not isinstance(rects, list) or len(rects) > 2000:
        raise b.AppError('Provenance rectangles are invalid.')
    for rect in rects:
        if not isinstance(rect, list) or len(rect) != 4 or any(type(v) not in {int, float} or not math.isfinite(v) or not 0 <= v <= 1 for v in rect):
            raise b.AppError('Provenance rectangles must contain normalized [x0, y0, x1, y1] coordinates.')
    match_mode = b.text_value(entry.get('match_mode', 'none'), 'Provenance match mode', 40)
    warning = b.text_value(entry.get('warning', ''), 'Provenance warning', 400)
    out = {
        'page': page,
        'quote': quote,
        'verified': verified,
        'word_indices': indices,
        'rects': rects,
        'match_mode': match_mode,
        'warning': warning,
    }
    if 'forward_filled' in entry:
        if type(entry['forward_filled']) is not bool:
            raise b.AppError('Provenance forward_filled flag must be true or false.')
        if entry['forward_filled']:
            out['forward_filled'] = True
    if 'source_row_id' in entry and entry['source_row_id'] is not None:
        b.identifier(entry['source_row_id'])
        out['source_row_id'] = entry['source_row_id']
    return out


def validate_backup(state, workspace_id, documents):
    if state is None:
        return _default(workspace_id)
    _keys(state, {'schema_version', 'workspace_id', 'version', 'schema', 'rows'}, 'Dataset curation state',
          {'schema_version', 'workspace_id', 'version', 'schema', 'rows'})
    if type(state['schema_version']) is not int or state['schema_version'] != 1 or state['workspace_id'] != workspace_id:
        raise b.AppError('Backup dataset schema or workspace is invalid.')
    _integer(state['version'], 'Dataset version')
    schema = _validate_schema(state['schema'])
    rows = state['rows']
    if not isinstance(rows, list) or len(rows) > ROW_LIMIT:
        raise b.AppError(f'Dataset supports at most {ROW_LIMIT:,} curated rows.', 413)
    doc_ids = {d['id'] for d in documents}
    seen_rows = set()
    clean_rows = []
    for row in rows:
        _keys(row, {'id', 'document_id', 'page', 'group_label', 'values', 'provenance', 'notes', 'archived', 'created_at', 'updated_at'},
              'Dataset row', {'id', 'document_id', 'values', 'provenance', 'archived', 'created_at', 'updated_at'})
        b.identifier(row['id'])
        if row['id'] in seen_rows:
            raise b.AppError('Duplicate dataset row identity.')
        seen_rows.add(row['id'])
        b.identifier(row['document_id'])
        if row['document_id'] not in doc_ids:
            raise b.AppError('Dataset row references a missing source.')
        if row.get('page') is not None:
            _integer(row['page'], 'Dataset row page', 1, b.PAGE_LIMIT)
        b.text_value(row.get('group_label', ''), 'Group label', 120)
        b.text_value(row.get('notes', ''), 'Row notes', 4000)
        if type(row['archived']) is not bool:
            raise b.AppError('Dataset row archived flag must be true or false.')
        b.text_value(row['created_at'], 'Row created date', 100, False)
        b.text_value(row['updated_at'], 'Row updated date', 100, False)
        if not isinstance(row['values'], dict) or not isinstance(row['provenance'], dict):
            raise b.AppError('Dataset row values and provenance must be objects.')
        for k, v in row['values'].items():
            if not isinstance(k, str) or not KEY_PATTERN.fullmatch(k):
                raise b.AppError('Invalid dataset value key.')
            b.text_value(v, k, 8000)
        clean_prov = {}
        for k, entry in row['provenance'].items():
            if not isinstance(k, str) or not KEY_PATTERN.fullmatch(k):
                raise b.AppError('Invalid dataset provenance key.')
            clean_prov[k] = _validate_provenance_entry(entry)
        clean_rows.append({
            'id': row['id'],
            'document_id': row['document_id'],
            'page': row.get('page'),
            'group_label': row.get('group_label', ''),
            'values': dict(row['values']),
            'provenance': clean_prov,
            'notes': row.get('notes', ''),
            'archived': row['archived'],
            'created_at': row['created_at'],
            'updated_at': row['updated_at'],
        })
    result = {'schema_version': 1, 'workspace_id': workspace_id, 'version': state['version'], 'schema': schema, 'rows': clean_rows}
    if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > STATE_LIMIT:
        raise b.AppError('Dataset state exceeds its 4 MB limit. Existing records were retained.', 413)
    return result


def remap_backup(state, workspace_id, mapping):
    result = copy.deepcopy(state)
    result['workspace_id'] = workspace_id
    row_id_map = {}
    for row in result['rows']:
        old_id = row['id']
        new_row_id = b.new_id()
        row_id_map[old_id] = new_row_id
        row['id'] = new_row_id
        row['document_id'] = mapping[row['document_id']]
    for row in result['rows']:
        for prov in row['provenance'].values():
            if prov.get('source_row_id') in row_id_map:
                prov['source_row_id'] = row_id_map[prov['source_row_id']]
            elif 'source_row_id' in prov:
                prov.pop('source_row_id', None)
    return result


def formula_guard(value):
    """Guard spreadsheet formula injection for CSV cells without corrupting signed numbers or '-' placeholders."""
    text = str(value if value is not None else '')
    stripped = text.strip()
    if not stripped or stripped in {'-', '—', '–'}:
        return text
    compact_num = stripped.replace(',', '')
    if NUMBER_PATTERN.fullmatch(compact_num):
        return text
    if text.lstrip().startswith(('=', '+', '-', '@', '\t', '\r')):
        return "'" + text
    return text


def _xlsx_col_ref(col_index):
    """Convert 1-based column index to Excel column letters (A, B, ..., AA)."""
    letters = []
    n = col_index
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters.append(chr(65 + rem))
    return ''.join(reversed(letters))


def _xlsx_sheet_xml(headers, rows, numeric_cols=None):
    numeric_cols = set(numeric_cols or ())
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        '<sheetData>',
    ]
    all_rows = [headers] + rows
    for r_idx, row in enumerate(all_rows, 1):
        cells = []
        style = ' s="1"' if r_idx == 1 else ''
        for c_idx, raw_val in enumerate(row, 1):
            ref = f'{_xlsx_col_ref(c_idx)}{r_idx}'
            text_val = str(raw_val if raw_val is not None else '')
            if r_idx > 1 and (c_idx - 1) in numeric_cols:
                try:
                    compact = _normalize_numeric_value(text_val)
                except b.AppError:
                    compact = ''
                if compact:
                    try:
                        parsed = float(compact)
                        if math.isfinite(parsed):
                            cells.append(f'<c r="{ref}" t="n"><v>{compact}</v></c>')
                            continue
                    except ValueError:
                        pass
            # Inline strings (t="inlineStr") are never evaluated as Excel formulas; do not add a visible leading apostrophe.
            clean = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', text_val)
            cells.append(f'<c r="{ref}" t="inlineStr"{style}><is><t xml:space="preserve">{xml_escape(clean)}</t></is></c>')
        lines.append(f'<row r="{r_idx}">' + ''.join(cells) + '</row>')
    lines.append('</sheetData></worksheet>')
    return ''.join(lines).encode('utf-8')


def build_xlsx(sheets):
    """Build a minimal, valid OOXML .xlsx archive in pure Python stdlib."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        content_types = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
            '<Default Extension="xml" ContentType="application/xml"/>',
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        ]
        wb_sheets = []
        wb_rels = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            '<Relationship Id="rIdStyle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        ]
        for idx, sheet_spec in enumerate(sheets, 1):
            if len(sheet_spec) == 4:
                sheet_name, headers, rows, numeric_cols = sheet_spec
            else:
                sheet_name, headers, rows = sheet_spec
                numeric_cols = None
            safe_name = re.sub(r'[\[\]:*?/\\]', '_', sheet_name)[:31] or f'Sheet{idx}'
            content_types.append(f'<Override PartName="/xl/worksheets/sheet{idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>')
            wb_sheets.append(f'<sheet name="{xml_escape(safe_name)}" sheetId="{idx}" r:id="rId{idx}"/>')
            wb_rels.append(f'<Relationship Id="rId{idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{idx}.xml"/>')
            zf.writestr(f'xl/worksheets/sheet{idx}.xml', _xlsx_sheet_xml(headers, rows, numeric_cols=numeric_cols))
        content_types.append('</Types>')
        wb_rels.append('</Relationships>')
        zf.writestr('[Content_Types].xml', ''.join(content_types).encode('utf-8'))
        zf.writestr('_rels/.rels', (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            '</Relationships>'
        ).encode('utf-8'))
        zf.writestr('xl/workbook.xml', (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets>' + ''.join(wb_sheets) + '</sheets></workbook>'
        ).encode('utf-8'))
        zf.writestr('xl/_rels/workbook.xml.rels', ''.join(wb_rels).encode('utf-8'))
        zf.writestr('xl/styles.xml', (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
            '</styleSheet>'
        ).encode('utf-8'))
    return buf.getvalue()


class DatasetCuration:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def supports(method, route):
        return (
            (method == 'GET' and route == '/api/dataset')
            or (method == 'POST' and route in {
                '/api/dataset/schema',
                '/api/dataset/row',
                '/api/dataset/verify',
                '/api/dataset/forward-fill',
            })
        )

    @staticmethod
    def key(workspace_id):
        return 'dataset:v1:' + workspace_id

    def _documents(self, workspace_id):
        rows = self.store.db.execute(
            'SELECT id, name, kind, metadata, archived, sha256 FROM documents WHERE workspace_id=? ORDER BY created_at, id',
            (workspace_id,),
        ).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item['metadata'] = json.loads(item['metadata'])
            result.append(item)
        return result

    def load(self, workspace_id):
        self.store._workspace(workspace_id)
        row = self.store.db.execute('SELECT value FROM settings WHERE key=?', (self.key(workspace_id),)).fetchone()
        if row is None:
            return _default(workspace_id)
        data = json.loads(row[0])
        return validate_backup(data, workspace_id, self._documents(workspace_id))

    def save(self, state):
        validated = validate_backup(state, state['workspace_id'], self._documents(state['workspace_id']))
        self.store.db.execute(
            'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
            (self.key(validated['workspace_id']), json.dumps(validated, ensure_ascii=False)),
        )

    def verify_quote(self, workspace_id, document_id, page, quote, geom_cache=None, raw_cache=None):
        """Deterministically verify a verbatim quote against an imported source."""
        clean_quote = str(quote or '').strip()
        if not clean_quote:
            return {
                'page': page,
                'quote': '',
                'verified': False,
                'word_indices': [],
                'rects': [],
                'match_mode': 'none',
                'warning': '',
            }
        if _quote_too_short(clean_quote):
            return {
                'page': page,
                'quote': clean_quote,
                'verified': False,
                'word_indices': [],
                'rects': [],
                'match_mode': 'too_short',
                'warning': f'Quote is too short to verify safely (enter at least {MIN_QUOTE_WORDS} words or {MIN_QUOTE_CHARS} characters).',
            }
        try:
            document = self.store._document(document_id, workspace_id)
        except b.AppError:
            return {
                'page': page,
                'quote': clean_quote,
                'verified': False,
                'word_indices': [],
                'rects': [],
                'match_mode': 'unverified',
                'warning': 'Linked source is missing from this workspace.',
            }
        if document['metadata'].get('catalogue_source') or document['kind'] in {'bib', 'ris', 'png', 'jpg', 'jpeg', 'webp'}:
            return {
                'page': page,
                'quote': clean_quote,
                'verified': False,
                'word_indices': [],
                'rects': [],
                'match_mode': 'unverified',
                'warning': 'Catalogue/image records do not contain full-text evidence.',
            }

        pages_rows = self.store.db.execute(
            'SELECT page, text FROM pages WHERE document_id=? ORDER BY page',
            (document['id'],),
        ).fetchall()
        page_texts = {r['page']: r['text'] for r in pages_rows}

        candidate_pages = []
        if page is not None and 1 <= page <= max(1, document['pages']):
            candidate_pages.append(page)
        for p_num in sorted(page_texts):
            if p_num not in candidate_pages and len(candidate_pages) < 40:
                candidate_pages.append(p_num)

        # PDF path: prefer exact word-box bounding rects via Reading._geometry_bytes (cached per page)
        if document['kind'] == 'pdf' and b.pdf_lib is not None:
            if raw_cache is not None and document['id'] in raw_cache:
                raw = raw_cache[document['id']]
            else:
                raw = self.store._bytes(document)
                if raw_cache is not None:
                    raw_cache[document['id']] = raw
            tokens = _match_tokens(clean_quote)
            anchor_tokens = sorted({_strip_outer_delimiters(t) for t in tokens if len(_strip_outer_delimiters(t)) >= 3}, key=len, reverse=True)
            for p_num in candidate_pages:
                if p_num != page:
                    norm_page_text = _normalize_match_text(page_texts.get(p_num, ''))
                    if anchor_tokens and not any(tok in norm_page_text for tok in anchor_tokens[:2]):
                        continue
                cache_key = (document['id'], p_num)
                if geom_cache is not None and cache_key in geom_cache:
                    geom = geom_cache[cache_key]
                else:
                    try:
                        geom = Reading._geometry_bytes(raw, document['id'], p_num)
                    except b.AppError:
                        geom = None
                    if geom_cache is not None:
                        geom_cache[cache_key] = geom
                if geom is None:
                    continue
                span = _find_word_span(geom['words'], clean_quote)
                if span is not None:
                    indices, rects, mode = span
                    return {
                        'page': p_num,
                        'quote': clean_quote,
                        'verified': True,
                        'word_indices': indices,
                        'rects': rects,
                        'match_mode': mode,
                        'warning': '' if (page is None or page == p_num) else f'Matched on page {p_num} (recorded page was {page}).',
                    }

        # Extracted-text fallback (strict whole-word/operator boundaries; cross-page quotes are not matched)
        for p_num in candidate_pages:
            if _match_whole_word_text(page_texts.get(p_num, ''), clean_quote):
                return {
                    'page': p_num,
                    'quote': clean_quote,
                    'verified': True,
                    'word_indices': [],
                    'rects': [],
                    'match_mode': 'text_whole_word',
                    'warning': '' if (page is None or page == p_num) else f'Matched on page {p_num} (recorded page was {page}).',
                }

        return {
            'page': page,
            'quote': clean_quote,
            'verified': False,
            'word_indices': [],
            'rects': [],
            'match_mode': 'unverified',
            'warning': 'Verbatim quote not found on a single page of the imported source (cross-page quotes are not auto-verified); check manually.',
        }

    def public(self, state):
        active_rows = [r for r in state['rows'] if not r['archived']]
        verified_cells = 0
        carried_cells = 0
        unverified_cells = 0
        missing_required_quotes = 0
        req_quote_cols = {c['key'] for c in state['schema']['columns'] if c.get('require_quote')}
        for row in active_rows:
            for col_key, val in row['values'].items():
                if not str(val or '').strip():
                    continue
                prov = row['provenance'].get(col_key)
                if prov and (prov.get('forward_filled') or prov.get('match_mode') == 'forward_filled'):
                    carried_cells += 1
                elif prov and prov.get('quote', '').strip():
                    if prov.get('verified'):
                        verified_cells += 1
                    else:
                        unverified_cells += 1
                elif col_key in req_quote_cols:
                    missing_required_quotes += 1
        return {
            **copy.deepcopy(state),
            'presets': PRESETS,
            'summary': {
                'columns': len(state['schema']['columns']),
                'active_rows': len(active_rows),
                'archived_rows': len(state['rows']) - len(active_rows),
                'verified_cells': verified_cells,
                'carried_cells': carried_cells,
                'unverified_cells': unverified_cells,
                'missing_required_quotes': missing_required_quotes,
            },
            'notice': 'Curated dataset values are local manual/reviewed entries. Verbatim quote checks verify single-page quotes (>= 3 words or 12 characters); review scientific interpretation manually.',
        }

    def _schema_impact(self, state, new_schema):
        old_cols = {c['key']: c for c in state['schema']['columns']}
        new_cols = {c['key']: c for c in new_schema['columns']}
        docs = {d['id']: (d['metadata'].get('title') or d['name']) for d in self._documents(state['workspace_id'])}
        removed_keys = [k for k in old_cols if k not in new_cols]
        removed_with_data = []
        active_rows = [r for r in state['rows'] if not r['archived']]
        for key in removed_keys:
            count = sum(1 for r in active_rows if str(r['values'].get(key, '')).strip())
            if count:
                removed_with_data.append({'key': key, 'label': old_cols[key]['label'], 'rows_affected': count})
        invalid_rows = []
        for idx, row in enumerate(active_rows, 1):
            row_issues = []
            for key, col in new_cols.items():
                val = row['values'].get(key, '')
                try:
                    _validate_typed_value(col, val)
                except b.AppError as exc:
                    row_issues.append(str(exc))
            if row_issues:
                label = docs.get(row['document_id'], 'Source') + (f' ({row["group_label"]})' if row.get('group_label') else f' · Row {idx}')
                invalid_rows.append({'row_id': row['id'], 'label': label, 'issues': row_issues[:5]})
        return {
            'removed_with_data': removed_with_data,
            'invalid_rows': invalid_rows[:25],
            'invalid_row_count': len(invalid_rows),
        }

    def _compute_forward_fill(self, state, columns=None):
        schema_cols = {c['key']: c for c in state['schema']['columns']}
        if columns is None:
            target_cols = [c['key'] for c in state['schema']['columns'] if c.get('group_key')]
        else:
            if not isinstance(columns, list) or not columns:
                raise b.AppError('Choose at least one column for forward-fill.')
            for key in columns:
                if key not in schema_cols:
                    raise b.AppError('Unknown dataset column: ' + str(key))
            target_cols = list(dict.fromkeys(columns))
        last_by_group = {}
        changes = []
        for row in state['rows']:
            if row['archived']:
                continue
            group_id = (row['document_id'], row.get('group_label', '').strip())
            prev = last_by_group.setdefault(group_id, {})
            for col_key in target_cols:
                current_val = str(row['values'].get(col_key, '')).strip()
                if current_val:
                    prev[col_key] = (current_val, row['id'], row['provenance'].get(col_key))
                elif col_key in prev:
                    fill_val, src_row_id, src_prov = prev[col_key]
                    changes.append({
                        'row_id': row['id'],
                        'document_id': row['document_id'],
                        'column': col_key,
                        'from': '',
                        'to': fill_val,
                        'source_row_id': src_row_id,
                        'source_provenance': copy.deepcopy(src_prov) if src_prov else None,
                    })
        return target_cols, changes

    def export_data(self, workspace_id, fmt='csv'):
        state = self.load(workspace_id)
        docs = {d['id']: d for d in self._documents(workspace_id)}
        cols = state['schema']['columns']
        active_rows = [r for r in state['rows'] if not r['archived']]

        headers = ['Source', 'Year', 'DOI', 'Group']
        for col in cols:
            headers.append(f'{col["label"]} ({col["unit"]})' if col.get('unit') else col['label'])
        headers.extend(['Verified Cells', 'Unverified Warnings', 'Notes'])

        table_rows = []
        prov_rows = []
        numeric_cols = {4 + idx for idx, col in enumerate(cols) if col.get('type') == 'number'}
        numeric_cols.add(4 + len(cols))  # Verified Cells count column
        for row in active_rows:
            doc = docs.get(row['document_id'])
            source_name = (doc['metadata'].get('title') or doc['name']) if doc else '[missing source]'
            year = doc['metadata'].get('year', '') if doc else ''
            doi = doc['metadata'].get('doi', '') if doc else ''
            verified_count = 0
            warnings = []
            cells = [source_name, year, doi, row.get('group_label', '')]
            for col in cols:
                key = col['key']
                val = row['values'].get(key, '')
                cells.append(val)
                prov = row['provenance'].get(key)
                if prov and prov.get('quote', '').strip():
                    is_carried = bool(prov.get('forward_filled') or prov.get('match_mode') == 'forward_filled')
                    if is_carried:
                        ver_label = 'Carried (verified)' if prov.get('verified') else 'Carried (unverified)'
                    elif prov.get('verified'):
                        verified_count += 1
                        ver_label = 'Yes'
                    else:
                        ver_label = 'No'
                        warnings.append(f'{col["label"]}: {prov.get("warning") or "unverified"}')
                    prov_rows.append([
                        row['id'],
                        source_name,
                        col['label'],
                        val,
                        str(prov.get('page') or ''),
                        ver_label,
                        prov.get('match_mode', ''),
                        prov.get('quote', ''),
                        prov.get('warning', ''),
                    ])
            cells.extend([str(verified_count), '; '.join(warnings), row.get('notes', '')])
            table_rows.append(cells)

        if fmt == 'csv':
            buf = io.StringIO(newline='')
            writer = csv.writer(buf)
            writer.writerow([formula_guard(h) for h in headers])
            for row_vals in table_rows:
                writer.writerow([formula_guard(v) for v in row_vals])
            return ('\ufeff' + buf.getvalue()).encode('utf-8'), 'text/csv; charset=utf-8', 'kosh-curated-dataset.csv'
        if fmt == 'xlsx':
            prov_headers = ['Row ID', 'Source', 'Column', 'Value', 'Page', 'Verified', 'Match Mode', 'Verbatim Quote', 'Warning']
            content = build_xlsx([
                ('Dataset', headers, table_rows, numeric_cols),
                ('Provenance', prov_headers, prov_rows, {4}),
            ])
            return content, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'kosh-curated-dataset.xlsx'
        raise b.AppError('Choose csv or xlsx for dataset export.')

    def dispatch(self, method, route, payload):
        if method == 'GET':
            _keys(payload, {'workspace_id'}, 'Dataset request', {'workspace_id'})
            return self.public(self.load(payload['workspace_id']))

        workspace_id = payload.get('workspace_id')
        b.identifier(workspace_id)
        if route == '/api/dataset/verify':
            _keys(payload, {'workspace_id', 'expected_version', 'row_id'}, 'Dataset verify', {'workspace_id', 'expected_version'})
            _integer(payload['expected_version'], 'Expected dataset version')
            state = self.load(workspace_id)
            if payload['expected_version'] != state['version']:
                raise b.AppError('Dataset changed in another window. Refresh before verifying.', 409)
            target_row_id = payload.get('row_id')
            if target_row_id is not None:
                b.identifier(target_row_id)
            updated = False
            geom_cache = {}
            raw_cache = {}
            for row in state['rows']:
                if target_row_id and row['id'] != target_row_id:
                    continue
                for col_key, prov in list(row['provenance'].items()):
                    if prov.get('quote', '').strip():
                        verified = self.verify_quote(
                            workspace_id,
                            row['document_id'],
                            prov.get('page') or row.get('page'),
                            prov['quote'],
                            geom_cache=geom_cache,
                            raw_cache=raw_cache,
                        )
                        if prov.get('forward_filled'):
                            verified['forward_filled'] = True
                            verified['match_mode'] = 'forward_filled'
                            if prov.get('source_row_id'):
                                verified['source_row_id'] = prov['source_row_id']
                            verified['warning'] = verified.get('warning') or 'Forward-filled from grouped row.'
                        if verified != prov:
                            row['provenance'][col_key] = verified
                            updated = True
            if updated:
                state['version'] += 1
                with self.store.db:
                    self.save(state)
            return self.public(state)

        if route == '/api/dataset/forward-fill':
            _keys(payload, {'workspace_id', 'expected_version', 'columns', 'apply'}, 'Forward-fill request', {'workspace_id'})
            state = self.load(workspace_id)
            apply_changes = bool(payload.get('apply', False))
            target_cols, changes = self._compute_forward_fill(state, payload.get('columns'))
            if not apply_changes:
                preview = [{k: v for k, v in ch.items() if k != 'source_provenance'} for ch in changes]
                return {'workspace_id': workspace_id, 'version': state['version'], 'columns': target_cols, 'changes': preview, 'count': len(preview), 'applied': False}
            _integer(payload.get('expected_version'), 'Expected dataset version')
            if payload['expected_version'] != state['version']:
                raise b.AppError('Dataset changed in another window. Refresh before applying forward-fill.', 409)
            if changes:
                by_id = {r['id']: r for r in state['rows']}
                stamp = b.now()
                for ch in changes:
                    row = by_id[ch['row_id']]
                    row['values'][ch['column']] = ch['to']
                    src_prov = ch['source_provenance']
                    if src_prov:
                        row['provenance'][ch['column']] = {
                            **src_prov,
                            'forward_filled': True,
                            'source_row_id': ch['source_row_id'],
                            'match_mode': 'forward_filled',
                            'warning': (src_prov.get('warning') or '') or 'Forward-filled from grouped row.',
                        }
                    else:
                        row['provenance'][ch['column']] = {
                            'page': None,
                            'quote': '',
                            'verified': False,
                            'word_indices': [],
                            'rects': [],
                            'forward_filled': True,
                            'source_row_id': ch['source_row_id'],
                            'match_mode': 'forward_filled',
                            'warning': 'Forward-filled from grouped row (no source quote attached).',
                        }
                    row['updated_at'] = stamp
                state['version'] += 1
                with self.store.db:
                    self.save(state)
            return {**self.public(state), 'applied': True, 'filled_count': len(changes)}

        if route == '/api/dataset/schema':
            _keys(payload, {'workspace_id', 'expected_version', 'schema', 'preset', 'confirm_impact'}, 'Dataset schema write', {'workspace_id', 'expected_version'})
            _integer(payload['expected_version'], 'Expected dataset version')
            state = self.load(workspace_id)
            if payload['expected_version'] != state['version']:
                raise b.AppError('Dataset schema changed in another window. Refresh before saving.', 409)
            if 'preset' in payload and payload['preset']:
                preset = PRESETS.get(payload['preset'])
                if preset is None:
                    raise b.AppError('Unknown dataset schema preset.')
                new_schema = _validate_schema({'name': preset['label'], 'description': preset['description'], 'columns': copy.deepcopy(preset['columns'])})
            elif 'schema' in payload:
                new_schema = _validate_schema(payload['schema'])
            else:
                raise b.AppError('Provide a schema object or preset name.')
            if new_schema == state['schema']:
                return self.public(state)
            impact = self._schema_impact(state, new_schema)
            has_impact = bool(impact['removed_with_data'] or impact['invalid_row_count'])
            if has_impact and payload.get('confirm_impact') is not True:
                return {**self.public(state), 'impact_required': True, 'impact': impact}
            new_keys = {c['key'] for c in new_schema['columns']}
            for row in state['rows']:
                row['values'] = {k: v for k, v in row['values'].items() if k in new_keys}
                row['provenance'] = {k: v for k, v in row['provenance'].items() if k in new_keys}
            state['schema'] = new_schema
            state['version'] += 1
            with self.store.db:
                self.save(state)
            return {**self.public(state), 'impact': impact}

        if route == '/api/dataset/row':
            _keys(payload, {'workspace_id', 'expected_version', 'id', 'document_id', 'page', 'group_label', 'values', 'provenance', 'notes', 'archived'},
                  'Dataset row write', {'workspace_id', 'expected_version'})
            _integer(payload['expected_version'], 'Expected dataset version')
            state = self.load(workspace_id)
            if payload['expected_version'] != state['version']:
                raise b.AppError('Dataset changed in another window. Refresh before saving.', 409)
            if not state['schema']['columns']:
                raise b.AppError('Define at least one column in the dataset schema before adding rows.')
            col_map = {c['key']: c for c in state['schema']['columns']}
            stamp = b.now()
            row_id = payload.get('id')
            if row_id:
                b.identifier(row_id)
                existing = next((r for r in state['rows'] if r['id'] == row_id), None)
                if existing is None:
                    raise b.AppError('Dataset row not found in this workspace.', 404)
                if 'archived' in payload and len(payload) == 4:
                    if type(payload['archived']) is not bool:
                        raise b.AppError('Archived must be true or false.')
                    existing['archived'] = payload['archived']
                    existing['updated_at'] = stamp
                    state['version'] += 1
                    with self.store.db:
                        self.save(state)
                    return self.public(state)
                doc_id = payload.get('document_id', existing['document_id'])
            else:
                existing = None
                doc_id = payload.get('document_id')
            self.store._document(doc_id, workspace_id)
            row_page = payload.get('page', existing['page'] if existing else None)
            if row_page is not None:
                _integer(row_page, 'Row page', 1, b.PAGE_LIMIT)
            group_label = b.text_value(payload.get('group_label', existing['group_label'] if existing else ''), 'Group label', 120).strip()
            notes = b.text_value(payload.get('notes', existing['notes'] if existing else ''), 'Row notes', 4000)
            archived = payload.get('archived', existing['archived'] if existing else False)
            if type(archived) is not bool:
                raise b.AppError('Archived must be true or false.')
            raw_values = payload.get('values', existing['values'] if existing else {})
            if not isinstance(raw_values, dict):
                raise b.AppError('Row values must be an object.')
            clean_values = {}
            for key, col in col_map.items():
                clean_values[key] = _validate_typed_value(col, raw_values.get(key, ''))

            raw_prov = payload.get('provenance', existing['provenance'] if existing else {})
            if not isinstance(raw_prov, dict):
                raise b.AppError('Row provenance must be an object.')
            clean_prov = {}
            row_geom_cache = {}
            row_raw_cache = {}
            for key in col_map:
                if key not in raw_prov or not raw_prov[key]:
                    continue
                item = raw_prov[key]
                if not isinstance(item, dict):
                    raise b.AppError('Cell provenance must be an object.')
                q = b.text_value(item.get('quote', ''), 'Provenance quote', b.CITATION_EXCERPT_LIMIT).strip()
                p = item.get('page', row_page)
                if p is not None:
                    _integer(p, 'Provenance page', 1, b.PAGE_LIMIT)
                if q:
                    clean_prov[key] = self.verify_quote(workspace_id, doc_id, p, q, geom_cache=row_geom_cache, raw_cache=row_raw_cache)
                elif p is not None:
                    clean_prov[key] = {'page': p, 'quote': '', 'verified': False, 'word_indices': [], 'rects': [], 'match_mode': 'page_only', 'warning': 'Page noted without verbatim quote.'}

            if existing:
                existing.update({
                    'document_id': doc_id,
                    'page': row_page,
                    'group_label': group_label,
                    'values': clean_values,
                    'provenance': clean_prov,
                    'notes': notes,
                    'archived': archived,
                    'updated_at': stamp,
                })
            else:
                if len(state['rows']) >= ROW_LIMIT:
                    raise b.AppError(f'Dataset supports at most {ROW_LIMIT:,} rows.', 413)
                state['rows'].append({
                    'id': b.new_id(),
                    'document_id': doc_id,
                    'page': row_page,
                    'group_label': group_label,
                    'values': clean_values,
                    'provenance': clean_prov,
                    'notes': notes,
                    'archived': archived,
                    'created_at': stamp,
                    'updated_at': stamp,
                })
            state['version'] += 1
            with self.store.db:
                self.save(state)
            return self.public(state)

        raise b.AppError('Dataset operation unavailable.', 404)
