"""Read-only 6-category writing, vocabulary, clean-public-language, and citation-to-claim audit.

Detection only: never mutates author prose, never sends text to any cloud AI
detector, and separates mechanical detection from human scientific judgement.
"""
from __future__ import annotations

from collections import Counter, defaultdict
import re

import backend as b
from reading import Reading


MARKER_RE = re.compile(r'\[\[(source|reference):([a-f0-9]{32})(?::(\d+))?\]\]')
FENCE_RE = re.compile(r'^\s*(`{3,}|~{3,})(.*)$')

STANDARD_ACRONYMS = {
    'CI', 'SD', 'SE', 'OR', 'HR', 'RR', 'IQR', 'BMI', 'CT', 'MRI', 'US', 'UK',
    'USA', 'EU', 'WHO', 'FDA', 'NIH', 'DNA', 'RNA', 'PCR', 'HIV', 'ICU', 'ER',
    'OT', 'OPD', 'IV', 'IM', 'SC', 'PO', 'PDF', 'CSV', 'XLSX', 'HTML', 'JSON',
    'XML', 'URL', 'DOI', 'PMID', 'ISBN', 'ISSN', 'HTTP', 'HTTPS', 'API', 'SQL',
    'UTC', 'AM', 'PM', 'ID', 'NO', 'OK', 'VS', 'NA', 'NR', 'NS', 'PRISMA',
    'CONSORT', 'STROBE', 'STARD', 'TRIPOD', 'IEC', 'IRB', 'ANOVA', 'ROC', 'AUC',
}

# Known spelling/hyphenation/clinical terminology drift pairs: (preferred, variants)
DRIFT_FAMILIES = [
    ('postoperative', ['post-operative', 'post operative']),
    ('preoperative', ['pre-operative', 'pre operative']),
    ('intraoperative', ['intra-operative', 'intra operative']),
    ('perioperative', ['peri-operative', 'peri operative']),
    ('follow-up', ['followup', 'follow up']),
    ('randomized', ['randomised']),
    ('analyzed', ['analysed']),
    ('center', ['centre']),
    ('tumor', ['tumour']),
    ('hemorrhage', ['haemorrhage']),
    ('anemia', ['anaemia']),
    ('ischemia', ['ischaemia']),
    ('edema', ['oedema']),
    ('esophagus', ['oesophagus']),
    ('modeling', ['modelling']),
    ('labeled', ['labelled']),
    ('baseline', ['base-line', 'base line']),
    ('subgroup', ['sub-group', 'sub group']),
    ('endpoint', ['end-point', 'end point']),
    ('multicenter', ['multi-center', 'multicentre', 'multi-centre']),
]

AI_TELL_PHRASES = [
    (r'\bdelve(?:s|d|ing)?\b', 'should-fix', 'Promotional/AI-register verb ("delve"); prefer a concrete academic verb such as "examine" or "analyze".'),
    (r'\btapestry\b', 'should-fix', 'Ornate AI-register metaphor ("tapestry"); replace with direct domain terminology.'),
    (r'\bpivotal\b', 'optional', 'Promotional adjective ("pivotal"); show the empirical importance instead of asserting it.'),
    (r'\bparamount\b', 'optional', 'Promotional adjective ("paramount"); state the concrete clinical or methodological consequence.'),
    (r'\bgroundbreaking\b', 'should-fix', 'Promotional phrasing ("groundbreaking") rarely fits peer-reviewed prose.'),
    (r'\bgame[- ]changer\b', 'must-fix', 'Informal promotional idiom ("game-changer") does not fit academic prose.'),
    (r'\btestament to\b', 'should-fix', 'Formulaic AI-register phrase ("testament to"); state the causal or statistical relationship directly.'),
    (r'\bin the realm of\b', 'should-fix', 'Filler phrasing ("in the realm of"); name the specific field or condition.'),
    (r'\bit is worth noting that\b', 'optional', 'Filler transition ("it is worth noting that"); state the point directly.'),
    (r'\bunderscores? the importance\b', 'should-fix', 'Formulaic AI-register transition ("underscores the importance"); specify what the finding changes.'),
    (r'\bmeticulously\b', 'optional', 'Adverbial inflation ("meticulously"); describe the concrete protocol step instead.'),
    (r'\bcomprehensive overview\b', 'optional', 'Vague framing ("comprehensive overview"); specify the scope or date window.'),
    (r'\bsheds? light on\b', 'optional', 'Cliché transition ("sheds light on"); specify what mechanism or association was estimated.'),
    (r'\bseamlessly\b', 'should-fix', 'Promotional adverb ("seamlessly"); describe measurable interoperability or workflow timing.'),
    (r'\bcutting[- ]edge\b', 'should-fix', 'Promotional cliché ("cutting-edge") does not belong in academic prose.'),
    (r'\brobust framework\b', 'optional', 'Vague AI-register phrase ("robust framework"); state the validation metric or design.'),
    (r'\bholistic approach\b', 'optional', 'Vague AI-register phrase ("holistic approach"); name the included components.'),
    (r'\bmyriad of\b', 'optional', 'Imprecise quantifier ("myriad of"); give the count or specific categories.'),
    (r'\bleverages?\b', 'optional', 'Corporate/AI-register verb ("leverage"); prefer "uses" or "applies".'),
]

VAGUE_ATTRIBUTION_RE = re.compile(
    r'\b(?:studies\s+(?:have\s+)?show(?:n)?|many\s+researchers|it\s+has\s+been\s+suggested|prior\s+literature\s+suggests|experts\s+agree)\b',
    re.IGNORECASE,
)

CODEBASE_SLANG_RE = re.compile(
    r'\b(?:hardcoded|refactor(?:ed|ing)?|backend|frontend|codebase|endpoint|workaround|hotfix)\b',
    re.IGNORECASE,
)

INTERNAL_CODE_PATTERNS = [
    (re.compile(r'\bDecision\s+D\d+(?:\.\d+)*\b', re.IGNORECASE), 'must-fix', 'Internal decision ID leaked into public prose; replace with a plain descriptive rule name.'),
    (re.compile(r'(?<!Decision\s)\bD\d{2,}(?:\.\d+)*\b'), 'must-fix', 'Possible leaked internal decision/plan code (e.g., D12); confirm or replace with plain domain text.'),
    (re.compile(r'\bReview\s+Code\s+[A-Z]\d+(?:\.\d+)*\b', re.IGNORECASE), 'must-fix', 'Internal review code leaked into public prose; remove before submission.'),
    (re.compile(r'\b(?:Stage|Phase)\s+\d+(?:\.\d+)?\b'), 'should-fix', 'Internal plan stage/phase label; confirm this is a named study/trial stage rather than an internal workflow label.'),
    (re.compile(r'\bNote\s+[A-Z]\.\d+(?:\.\d+)+\b'), 'must-fix', 'Internal cross-reference code (e.g., Note A.3.4) leaked into public text.'),
    (re.compile(r'\b(?:Ticket|Issue|PR)\s*#\d+\b', re.IGNORECASE), 'must-fix', 'Internal tracker/PR number leaked into manuscript prose.'),
    (re.compile(r'\bcommit\s+[0-9a-f]{7,40}\b', re.IGNORECASE), 'must-fix', 'Git commit hash in manuscript prose; replace with version or archive release reference.'),
    (re.compile(r'\b(?:TODO|FIXME|TBD|WIP)\b'), 'must-fix', 'Unfinished author placeholder remains in draft.'),
    (re.compile(r'\bwork/[a-z0-9._-]+/', re.IGNORECASE), 'must-fix', 'Internal local workspace path leaked into manuscript text.'),
]

APPENDIX_DEFER_RE = re.compile(
    r'\b(?:see|refer\s+to|deferred\s+to|details?\s+in|described\s+in|provided\s+in|shown\s+in|available\s+in)\s+(?:the\s+)?(?:Appendix|Supplement(?:ary)?(?:\s+(?:Table|Figure|Material|Methods|File|Appendix))?\s*[A-Z0-9.-]*)',
    re.IGNORECASE,
)

DENOMINATOR_ANCHOR_RE = re.compile(
    r'(?:\b\d+\s*/\s*\d+\b|\bn\s*=\s*\d+|\bN\s*=\s*\d+|\bof\s+\d+\b|\bper\s+\d+|\bpatients?\b|\bcases?\b|\bparticipants?\b|\bsubjects?\b|\bsamples?\b|\btrials?\b|\bprocedures?\b|\beyes?\b|\bstudies\b|\bCI\b|\bIQR\b|\bSD\b|±|\brange\b|\bscale\b)',
    re.IGNORECASE,
)


def _strip_markers(text):
    return MARKER_RE.sub('', text)


def _iter_prose_lines(body):
    fence = None
    for idx, raw_line in enumerate(body.splitlines(), 1):
        match = FENCE_RE.match(raw_line)
        if match:
            if fence is None:
                fence = match[1]
            elif match[1][0] == fence[0] and len(match[1]) >= len(fence) and not match[2].strip():
                fence = None
            continue
        if fence is not None:
            continue
        yield idx, raw_line


def _split_sentences(line):
    cleaned = line.strip()
    if not cleaned:
        return []
    parts = re.split(r'(?<=[.!?])\s+', cleaned)
    return [p for p in parts if p.strip()]


def _extract_citation_anchors(body):
    """Extract enclosing sentence anchors using the exact same boundary rules as Verify's Claim Review."""
    entries = []
    boundary_re = re.compile(r'[.!?]["\'”’)]*(?=\s|$)')
    trailing_re = re.compile(r'[.!?]["\'”’)]*$')
    inline_code_re = re.compile(r'(`+)(.*?)\1(?!`)')
    for line_no, line in _iter_prose_lines(body):
        prose = inline_code_re.sub(lambda m: ' ' * len(m[0]), line)
        matches = list(MARKER_RE.finditer(prose))
        if not matches:
            continue
        masked = re.sub(r'\[\[[^\]\n]*\]\]', lambda m: ' ' * len(m[0]), prose)
        boundaries = list(boundary_re.finditer(masked))
        for match in matches:
            kind, doc_id, page_str = match[1], match[2], match[3]
            at = match.start()
            prefix = masked[:at].rstrip()
            trailing = trailing_re.search(prefix)
            position = trailing.start() if trailing else at
            left_matches = [bm for bm in boundaries if bm.end() <= position]
            left = left_matches[-1].end() if left_matches else 0
            right_match = next((bm for bm in boundaries if bm.start() >= position), None)
            right = right_match.end() if right_match else len(line)
            anchor = line[left:right].strip()
            entries.append({
                'line': line_no,
                'marker': match[0],
                'kind': kind,
                'document_id': doc_id,
                'page': int(page_str) if page_str else None,
                'sentence': anchor,
            })
    return entries


def audit_note(store, workspace_id, note_id, expected_version):
    """Run read-only 6-category writing audit + clean public language + citation-to-claim coverage."""
    workspace = store._workspace(workspace_id)
    b.identifier(note_id)
    note = store.db.execute(
        'SELECT * FROM notes WHERE id=? AND workspace_id=?',
        (note_id, workspace['id']),
    ).fetchone()
    if note is None:
        raise b.AppError('Note not found in this workspace.', 404)
    if type(expected_version) is not int or expected_version != note['version']:
        raise b.AppError('This note changed elsewhere. Save or reload the current draft before running the audit.', 409)

    body = note['body'] or ''
    findings = []
    glossary = []
    total_detected = 0

    def add(category, severity, line, quote, explanation):
        nonlocal total_detected
        total_detected += 1
        if len(findings) < 500:
            findings.append({
                'category': category,
                'severity': severity,
                'line': line,
                'quote': quote[:240],
                'explanation': explanation,
            })

    # 1. Terminology drift + canonical glossary
    term_hits = defaultdict(lambda: defaultdict(list))  # canonical -> variant_lower -> [line_nos]
    hyphen_pairs = defaultdict(lambda: defaultdict(list))  # collapsed -> surface -> [line_nos]
    closed_words = defaultdict(list)  # lower word (>=6 chars) -> [line_nos]
    for line_no, line in _iter_prose_lines(body):
        prose = _strip_markers(line)
        for preferred, variants in DRIFT_FAMILIES:
            all_forms = [preferred] + variants
            for form in all_forms:
                if re.search(r'\b' + re.escape(form) + r'\b', prose, re.IGNORECASE):
                    term_hits[preferred][form.lower()].append(line_no)
        # Generic hyphenation drift (order-independent: "longterm" before or after "long-term")
        for m in re.finditer(r'\b([A-Za-z]{3,}-[A-Za-z]{3,})\b', prose):
            surf = m[1].lower()
            collapsed = surf.replace('-', '')
            hyphen_pairs[collapsed][surf].append(line_no)
        for m in re.finditer(r'\b([A-Za-z]{6,})\b', prose):
            closed_words[m[1].lower()].append(line_no)
    for collapsed, forms in hyphen_pairs.items():
        if collapsed in closed_words:
            forms[collapsed].extend(closed_words[collapsed])

    for preferred, forms in term_hits.items():
        if len(forms) >= 2:
            counts = {k: len(v) for k, v in forms.items()}
            dominant = max(counts, key=lambda k: (counts[k], k == preferred))
            retired = [k for k in counts if k != dominant]
            first_alt_line = min(forms[retired[0]])
            glossary.append({
                'preferred': dominant,
                'retired': retired,
                'counts': counts,
            })
            add(
                'terminology_drift',
                'should-fix',
                first_alt_line,
                f'"{dominant}" vs "{", ".join(retired)}"',
                f'Inconsistent spelling/terminology across the draft ({", ".join(f"{k}×{v}" for k, v in counts.items())}). Standardize on one preferred term.',
            )
    seen_glossary_keys = {g['preferred'] for g in glossary} | {r for g in glossary for r in g['retired']}
    for collapsed, forms in hyphen_pairs.items():
        if len(forms) >= 2 and not (set(forms) & seen_glossary_keys):
            counts = {k: len(v) for k, v in forms.items()}
            # On 1:1 ties prefer the closed/standard form over an ad-hoc hyphenated split (e.g. 'retrospective' over 'retro-spective')
            dominant = max(counts, key=lambda k: (counts[k], '-' not in k, k))
            retired = [k for k in counts if k != dominant]
            glossary.append({'preferred': dominant, 'retired': retired, 'counts': counts})
            add(
                'terminology_drift',
                'should-fix',
                min(forms[retired[0]]),
                f'"{dominant}" vs "{", ".join(retired)}"',
                'Hyphenation varies across the manuscript. Pick one consistent form for the canonical glossary.',
            )

    # 2. Undefined jargon & insider shorthand
    defined_acronyms = set(STANDARD_ACRONYMS)
    flagged_acronyms = set()
    for line_no, line in _iter_prose_lines(body):
        prose = _strip_markers(line)
        # Skip markdown headings when checking first-use definitions only if heading is short? No, check definitions everywhere
        for def_match in re.finditer(r'\(([A-Z][A-Z0-9]{1,7})\)', prose):
            defined_acronyms.add(def_match[1])
        for def_match in re.finditer(r'\b([A-Z][A-Z0-9]{1,7})\s*\([^)]{3,80}\)', prose):
            defined_acronyms.add(def_match[1])
        for acr in re.finditer(r'\b([A-Z]{2,8})\b', prose):
            token = acr[1]
            if token in defined_acronyms or token in flagged_acronyms:
                continue
            # Ignore Roman numerals I, II, III, IV, V, VI, VII, VIII, IX, X
            if re.fullmatch(r'[IVX]+', token):
                continue
            flagged_acronyms.add(token)
            add(
                'undefined_jargon',
                'should-fix',
                line_no,
                token,
                f'Abbreviation "{token}" appears before being defined in plain words (e.g., Full Name ({token})).',
            )
        # Insider codebase identifiers (snake_case or camelCase) outside inline code
        no_code = re.sub(r'`[^`]+`', ' ', prose)
        for ident in re.finditer(r'\b[a-z]+_[a-z0-9_]+\b', no_code):
            add(
                'undefined_jargon',
                'must-fix',
                line_no,
                ident[0],
                f'Codebase-style identifier "{ident[0]}" appears in prose. Replace with plain domain terminology or define it explicitly.',
            )

    # 3. Unexplained metrics & numbers
    for line_no, line in _iter_prose_lines(body):
        prose = _strip_markers(line)
        if line.lstrip().startswith(('|', '#', '![')):
            continue
        for sent in _split_sentences(prose):
            pct = re.search(r'\b\d+(?:\.\d+)?%', sent)
            if pct and not DENOMINATOR_ANCHOR_RE.search(sent):
                add(
                    'unexplained_metrics',
                    'should-fix',
                    line_no,
                    sent[:180],
                    f'Percentage "{pct[0]}" is reported without an inline denominator or concrete sample anchor in the same sentence.',
                )
            pval = re.search(r'\bp\s*[<>=]\s*0?\.\d+', sent, re.IGNORECASE)
            if pval and not re.search(r'(?:\bOR\b|\bHR\b|\bRR\b|\bMD\b|\bSMD\b|\bCI\b|%|±|\bmean\b|\bmedian\b|\bdifference\b|\beffect\b)', sent):
                add(
                    'unexplained_metrics',
                    'optional',
                    line_no,
                    sent[:180],
                    f'Statistical p-value ("{pval[0]}") appears without an accompanying effect size or interval in the same sentence.',
                )

    # 4. Register & AI-writing tells
    em_dash_lines = []
    for line_no, line in _iter_prose_lines(body):
        prose = _strip_markers(line)
        if '—' in prose:
            em_dash_lines.append((line_no, prose.count('—'), prose.strip()[:160]))
        for pattern, sev, explanation in AI_TELL_PHRASES:
            for m in re.finditer(pattern, prose, re.IGNORECASE):
                add('register_and_ai_tells', sev, line_no, m[0], explanation)
        for m in CODEBASE_SLANG_RE.finditer(prose):
            add('register_and_ai_tells', 'should-fix', line_no, m[0], f'Software/implementation slang ("{m[0]}") may not fit clinical or academic register.')
        for sent in _split_sentences(line):
            vague = VAGUE_ATTRIBUTION_RE.search(sent)
            if vague and not MARKER_RE.search(sent):
                add('register_and_ai_tells', 'must-fix', line_no, sent[:180], f'Vague attribution ("{vague[0]}") has no citation marker in the same sentence.')
    total_em = sum(c for _, c, _ in em_dash_lines)
    if total_em >= 3:
        add(
            'register_and_ai_tells',
            'optional',
            em_dash_lines[0][0],
            em_dash_lines[0][2],
            f'Draft contains {total_em} em-dashes (—). Consider trimming em-dashes for cleaner academic rhythm.',
        )

    # 5. Caption, table, and legend clarity
    lines_list = body.splitlines()
    for idx, line in enumerate(lines_list, 1):
        img = re.search(r'!\[([^\]]*)\]\([^)]+\)', line)
        if img:
            caption = img[1].strip()
            words = caption.split()
            if not caption:
                add('caption_table_legend', 'must-fix', idx, img[0][:120], 'Figure image has an empty alt/caption text.')
            elif len(words) > 45:
                add('caption_table_legend', 'should-fix', idx, caption[:160], f'Figure caption is {len(words)} words (>45). Tighten or move extended commentary into the body.')
        cap_line = re.match(r'^\s*(?:\*\*)?(?:Table|Figure|Fig\.)\s+\d+[.:]?\s*(.+)$', line, re.IGNORECASE)
        if cap_line and len(cap_line[1].split()) > 55:
            add('caption_table_legend', 'should-fix', idx, line.strip()[:160], 'Table/figure caption exceeds 55 words; verify it stays scannable.')
        # Markdown table header check
        if line.strip().startswith('|') and idx < len(lines_list) and re.match(r'^\s*\|[\s:|-]+\|\s*$', lines_list[idx]):
            headers = [cell.strip() for cell in line.strip().strip('|').split('|')]
            if any(not h for h in headers):
                add('caption_table_legend', 'must-fix', idx, line.strip()[:160], 'Markdown table has an empty header cell.')
            # Check if next data row has numbers while header lacks units/parentheses/n/%
            if idx + 1 < len(lines_list) and lines_list[idx + 1].strip().startswith('|'):
                data_cells = [cell.strip() for cell in lines_list[idx + 1].strip().strip('|').split('|')]
                for h, d in zip(headers, data_cells):
                    if h and re.search(r'^\d+(?:\.\d+)?$', d) and not re.search(r'(?:%|n\b|N\b|year|age|count|score|rate|ratio|\([^)]+\))', h, re.IGNORECASE):
                        add('caption_table_legend', 'optional', idx, f'{h} -> {d}', f'Numeric table column "{h}" has no unit or denominator in its header.')

    # 6. Main-text self-sufficiency
    in_appendix = False
    for line_no, line in _iter_prose_lines(body):
        if re.match(r'^#{1,6}\s+(?:Appendix|Supplementary|Supplement)\b', line, re.IGNORECASE):
            in_appendix = True
            continue
        if in_appendix:
            continue
        m = APPENDIX_DEFER_RE.search(line)
        if m:
            add(
                'main_text_self_sufficiency',
                'should-fix',
                line_no,
                line.strip()[:180],
                f'Main text defers to "{m[0]}". Ensure human reviewers who do not read appendices still have the essential definition or primary result inline.',
            )

    # Clean Public Language check (leaked internal plan/review/stage codes)
    clean_language_findings = []
    for line_no, line in _iter_prose_lines(body):
        prose = _strip_markers(line)
        for pattern, sev, explanation in INTERNAL_CODE_PATTERNS:
            for m in pattern.finditer(prose):
                clean_language_findings.append({
                    'severity': sev,
                    'line': line_no,
                    'quote': m[0],
                    'context': prose.strip()[:180],
                    'explanation': explanation,
                })

    # Citation-to-claim bridge coverage
    reading = Reading(store)
    reading_public = reading.public(reading.load(workspace['id']))
    note_claims = [c for c in reading_public['claims'] if not c['archived'] and c['note_id'] == note['id']]
    docs_by_id = {
        row['id']: row['name']
        for row in store.db.execute('SELECT id, name FROM documents WHERE workspace_id=?', (workspace['id'],))
    }
    raw_citations = _extract_citation_anchors(body)
    coverage_items = []
    linked_count = 0
    checked_count = 0
    stale_count = 0
    for item in raw_citations:
        matched_claim = next(
            (c for c in note_claims if c.get('document_id') == item['document_id'] and c['claim_anchor'] == item['sentence']),
            None,
        )
        if matched_claim is None:
            # Also check substring match on the sentence without markers
            clean_sent = _strip_markers(item['sentence']).strip()
            matched_claim = next(
                (c for c in note_claims if c.get('document_id') == item['document_id'] and (c['claim_anchor'] in item['sentence'] or (clean_sent and clean_sent in c['claim_anchor']))),
                None,
            )
        status = 'unlinked'
        is_stale = False
        claim_id = None
        if matched_claim:
            linked_count += 1
            claim_id = matched_claim['id']
            status = matched_claim['status']
            is_stale = bool(matched_claim.get('stale')) or matched_claim['note_version'] != note['version']
            if status == 'checked' and not is_stale:
                checked_count += 1
            if is_stale:
                stale_count += 1
        coverage_items.append({
            **item,
            'source_name': docs_by_id.get(item['document_id'], 'Unresolved source'),
            'linked': matched_claim is not None,
            'claim_id': claim_id,
            'claim_status': status,
            'stale': is_stale,
        })

    by_category = Counter(f['category'] for f in findings)
    by_severity = Counter(f['severity'] for f in findings)

    return {
        'workspace_id': workspace['id'],
        'note_id': note['id'],
        'note_title': note['title'],
        'version': note['version'],
        'checked_at': b.now(),
        'read_only': True,
        'findings': findings,
        'glossary': glossary,
        'clean_public_language': clean_language_findings,
        'citation_coverage': {
            'total_citations': len(coverage_items),
            'linked_count': linked_count,
            'checked_count': checked_count,
            'unlinked_count': len(coverage_items) - linked_count,
            'stale_count': stale_count,
            'items': coverage_items,
        },
        'counts': {
            'total_findings': len(findings),
            'total_detected': total_detected,
            'truncated': total_detected > len(findings),
            'must_fix': by_severity.get('must-fix', 0),
            'should_fix': by_severity.get('should-fix', 0),
            'optional': by_severity.get('optional', 0),
            'clean_language_flags': len(clean_language_findings),
            'by_category': {
                cat: by_category.get(cat, 0)
                for cat in (
                    'terminology_drift',
                    'undefined_jargon',
                    'unexplained_metrics',
                    'register_and_ai_tells',
                    'caption_table_legend',
                    'main_text_self_sufficiency',
                )
            },
        },
        'provider_audit_prompt': build_provider_audit_prompt(note['title']),
        'notice': 'Read-only detection pass on the saved draft. Author prose is never modified. Review each flag manually; local rules do not substitute for domain peer review.',
    }


def build_provider_audit_prompt(title='', field='clinical and surgical research'):
    return (
        f'Run a read-only writing style, vocabulary, and register audit on the draft "{title or "Untitled draft"}".\n'
        f'Target reader: a smart first-year PhD student or surgical trainee in {field} outside this narrow subfield.\n'
        'Rules:\n'
        '1. Detection only. Do not rewrite my prose or edit any manuscript text. Preserve my voice.\n'
        '2. For every finding report: line number, exact quoted phrase, category, severity (must-fix / should-fix / optional), and a 1-2 sentence plain-language explanation.\n'
        '3. Audit all six categories explicitly: (1) Terminology drift + canonical glossary table, (2) Undefined jargon and insider shorthand, '
        '(3) Unexplained metrics and missing denominators, (4) Register and AI-writing tells, (5) Caption, table, and legend clarity, '
        '(6) Main-text self-sufficiency (flag anything relying on unreviewed appendices), plus leaked internal plan/review codes.'
    )
