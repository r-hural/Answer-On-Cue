import pytest

from app.features.qa_import.parser import (
    MAX_FILE_BYTES,
    QaFileError,
    parse,
    question_key,
    topic_key,
)

Q1 = "Kto rządził w Atenach?"
A1 = "Zgromadzenie obywateli."
Q2 = "Czym była Rada Pięciuset?"
A2 = "Organem przygotowującym obrady zgromadzenia."


def rows(parsed):
    return [(r.row, r.question, r.answer, r.topic, r.problems) for r in parsed.rows]


def error(data: bytes, extension: str = ".csv") -> QaFileError:
    with pytest.raises(QaFileError) as caught:
        parse(data, extension)
    return caught.value


def table(lines: list[str], sep: str = ",") -> bytes:
    return "\n".join(sep.join(cells) for cells in lines).encode()


EXPECTED = [(1, Q1, A1, None, ()), (2, Q2, A2, None, ())]


def test_table_comma():
    parsed = parse(table([["question", "answer"], [Q1, A1], [Q2, A2]]), ".csv")
    assert parsed.format == "table"
    assert rows(parsed) == EXPECTED
    assert parsed.ignored_columns == [] and parsed.ignored_lines == 0


@pytest.mark.parametrize(
    ("sep", "extension"), [(";", ".csv"), ("\t", ".csv"), ("\t", ".tsv"), (",", ".csv")]
)
def test_delimiters(sep, extension):
    parsed = parse(table([["question", "answer"], [Q1, A1], [Q2, A2]], sep), extension)
    assert rows(parsed) == EXPECTED


def test_semicolon_keeps_commas_in_answers():
    answer = "Zgromadzenie, rada, sądy."
    parsed = parse(table([["question", "answer"], [Q1, answer]], ";"), ".csv")
    assert rows(parsed) == [(1, Q1, answer, None, ())]


def test_bom_and_header_case():
    data = "﻿ Question , ANSWER , Topic \n" + f"{Q1},{A1},Ateny\n"
    parsed = parse(data.encode(), ".csv")
    assert rows(parsed) == [(1, Q1, A1, "Ateny", ())]


def test_quoted_multiline_cell():
    answer = 'Pierwsza linia,\ndruga z "cytatem",\ntrzecia.'
    data = f'question,answer\n{Q1},"Pierwsza linia,\ndruga z ""cytatem"",\ntrzecia."\n{Q2},{A2}\n'
    parsed = parse(data.encode(), ".csv")
    assert rows(parsed) == [(1, Q1, answer, None, ()), (2, Q2, A2, None, ())]
    assert parsed.rows[0].answer.count('"') == 2  # the doubled quote is one "


def test_blank_records_and_trimming():
    data = f"question;answer\n\n  {Q1}  ;  Pierwsza   linia  \n;\n\n{Q2};{A2}\n"
    parsed = parse(data.encode(), ".csv")
    assert rows(parsed) == [(1, Q1, "Pierwsza   linia", None, ()), (2, Q2, A2, None, ())]


def test_inner_line_breaks_are_kept():
    data = f'question;answer\n{Q1};"  raz\n  dwa  "\n'
    assert parse(data.encode(), ".csv").rows[0].answer == "raz\n  dwa"


def test_extra_and_missing_columns():
    parsed = parse(table([["question", "answer", "notes"], [Q1, A1, "x"], [Q2]], ";"), ".csv")
    assert parsed.ignored_columns == ["notes"]
    assert rows(parsed) == [(1, Q1, A1, None, ()), (2, Q2, "", None, ("answer_missing",))]


def test_header_errors():
    assert error(table([["question", "topic"], [Q1, "x"]])).code == "no_header"
    assert error(b"question,answer\n").code == "no_rows"
    assert error(b"question,answer\n\n  \n").code == "no_rows"


def test_malformed_table():
    data = f'question;answer\n{Q1};{A1}\n{Q2};"nie zamknięty\n{Q1};{A1}\n'
    caught = error(data.encode())
    assert caught.code == "malformed"
    assert "near row 2" in caught.message
    assert caught.message.startswith("The file could not be read as a table")


def test_cell_past_the_field_limit():
    data = f'question;answer\n{Q1};"{"x" * 140_000}"\n'
    assert error(data.encode()).code == "malformed"


BLOCKS = """Wstęp, którego nie ma w pytaniach.
Druga linia wstępu.

Topic: Ateny
Q: Kto rządził w Atenach?
A: Zgromadzenie obywateli.
Druga linia odpowiedzi.

q: Czym była Rada Pięciuset?
a: Organem przygotowującym obrady.
Topic:
**Q:** Czym była Sparta?
**A:** Państwem wojskowym.
## Q: Kto był królem Sparty?
## A: Dwaj królowie naraz.
"""


def test_blocks():
    parsed = parse(BLOCKS.encode(), ".txt")
    assert parsed.format == "blocks"
    assert parsed.ignored_lines == 2
    assert rows(parsed) == [
        (1, Q1, "Zgromadzenie obywateli.\nDruga linia odpowiedzi.", "Ateny", ()),
        (2, Q2, "Organem przygotowującym obrady.", "Ateny", ()),
        (3, "Czym była Sparta?", "Państwem wojskowym.", None, ()),
        (4, "Kto był królem Sparty?", "Dwaj królowie naraz.", None, ()),
    ]
    assert parse(BLOCKS.encode(), ".md").format == "blocks"


def test_blocks_edge_cases():
    data = f"A: Odpowiedź bez pytania.\nQ: {Q1}\nQ: {Q2}\nA: {A2}\n"
    assert rows(parse(data.encode(), ".txt")) == [
        (1, "", "Odpowiedź bez pytania.", None, ("question_missing",)),
        (2, Q1, "", None, ("answer_missing",)),
        (3, Q2, A2, None, ()),
    ]
    assert error(b"Tylko tekst.\nBez znacznikow.\n", ".txt").code == "no_rows"
    assert error(b"Topic: Ateny\n", ".txt").code == "no_rows"


@pytest.mark.parametrize(
    ("question", "answer", "topic", "problems"),
    [
        ("x" * 9, A1, None, ("question_short",)),
        ("x" * 10, A1, None, ()),
        ("x" * 400, A1, None, ()),
        ("x" * 401, A1, None, ("question_long",)),
        (Q1, "y" * 4000, None, ()),
        (Q1, "y" * 4001, None, ("answer_long",)),
        (Q1, A1, "t" * 201, ("topic_long",)),
        (Q1, A1, "t" * 200, ()),
        ("", A1, None, ("question_missing",)),
    ],
)
def test_problems(question, answer, topic, problems):
    header = ["question", "answer", "topic"]
    parsed = parse(table([header, [question or " ", answer, topic or ""]], ";"), ".csv")
    assert parsed.rows[0].problems == problems


def test_limits():
    header = "question;answer\n"
    five_hundred = header + "".join(f"Pytanie numer {n}?;Odpowiedź {n}.\n" for n in range(500))
    assert len(parse(five_hundred.encode(), ".csv").rows) == 500
    caught = error((five_hundred + "Pytanie ostatnie?;Tak.\n").encode())
    assert caught.code == "too_many" and "501" in caught.message
    assert error(b"x" * (MAX_FILE_BYTES + 1)).code == "too_large"
    assert error(b"").code == "empty"
    assert error(b"  \n\t\n").code == "empty"


def test_encoding():
    assert error("Pytanie o żółć".encode("cp1250")).code == "not_utf8"


@pytest.mark.parametrize("extension", [".pdf", ".docx", ""])
def test_extension(extension):
    assert error(b"question,answer\n", extension).code == "unsupported"


def test_keys():
    assert question_key("What is  X?") == question_key("what is x")
    assert topic_key("  Ancient   Rome ") == topic_key("ancient rome")


def test_no_silent_drop():
    lines = [
        "question;answer;topic",
        f"{Q1};{A1};Ateny",
        "krótkie;odpowiedź;",
        f"{Q2};;",
        "",
        f";{A2};",
        f'{Q1};"wiele\nlinii";Ateny',
        f"{Q2};{A2};{'t' * 201}",
    ]
    parsed = parse("\n".join(lines).encode(), ".csv")
    assert [r.row for r in parsed.rows] == list(range(1, 7))
