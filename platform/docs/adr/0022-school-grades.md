# 0022 School grades

**Status:** accepted 2026-11-22 (extends ADR 0018 school core)

**Scope:** assessments per class (a quiz, test or homework with a maximum and a date), one score per student, per-student averages, a staff CSV. Out of this slice: weighted categories, letter grades or grading scales, report cards and transcripts, rubrics and comments per criterion, parent or student viewing (no parent accounts yet), grade-change notifications, locking a term, assignments with files and due dates.

**Model (migration 0019):** `assessments` (class, title, `max_points` 0.01 to 10000, date) and `grades` (assessment, student, `score` null or 0 and up, optional note, who and when). A blank score means "not graded" and is **not stored as zero**; zero is a real score. A student is graded only in a class they are enrolled in; the score cannot exceed the assessment's maximum. Row-level security: staff see everything, a teacher sees only the assessments and grades of classes they teach, everyone else sees none (tested on the tables directly).

**Permissions:** new `grades.write` for owners, admins and teachers (a teacher only for a class they teach: the database function `assert_class_grader` is the one rule, with the null-role test first, as in attendance). Reading the grades screens needs `school.read`; the CSV is staff only (`school.write`), audited, formula-safe. Finance, volunteers and outsiders see nothing.

**Writes are checked functions:** `create_assessment`, `set_grades` (insert or correct, all rows or none, up to 300 rows, bounds and enrolment checked), `delete_assessment` (cascades the grades, audited). No direct table writes.

**Averages:** per student, points earned divided by the points possible **on the assessments they have a score for** (ungraded ones are left out, not counted as zero; a student with no scores shows a dash, not 0%); the class average is the mean of those student percentages; one decimal place.

**Screens:** under each class on the School page: the assessment list (date, out of, "N of M graded", average), add assessment (maximum validated), a gradebook per assessment (a score box per active enrolled student; a value above the maximum or not a number blocks saving; blank stays ungraded; commas accepted as decimal marks), delete with confirmation, the averages table, and for staff the CSV. English, Arabic, Urdu.

**Verification:** 13 API tests on real Postgres (creation and validation, teacher scope, scores with decimals/blanks/zero, all-or-nothing refusals for over-max, negative, outside the class and bad shapes, withdrawn students, 12-way parallel saves, the average maths against the database, isolation between two teachers, finance/outsider/anonymous on every route, the CSV, other organisations, the database called as a stranger, and row-level security read directly), the permission-matrix and drift tests, 6 UI tests and 2 browser steps. Breakages caught: over-maximum scores, a student outside the class, any teacher grading any class, a null role slipping through, grades visible to everyone (needed a direct row-level-security test because the API paths hide the rows by other joins), ungraded counted as zero, and four in the UI (over-max allowed, delete without confirmation, a teacher getting the CSV, a blank sent as zero).

**Limits (ponytail):** no weighting (every assessment counts by its points), no scales or letter grades, no terms or locking (a teacher may correct any score of their classes at any time, audited), no parent or student view, no notes in the UI (the note column exists and the API accepts it), 300 students per assessment, no import of scores from a spreadsheet.
