from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator


def _unicode_text(value: str) -> str:
    # JSON can carry a lone UTF-16 surrogate. SQLite TEXT requires valid Unicode.
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError("文本包含不完整的 Unicode 字符。") from exc
    return value


Text = Annotated[str, AfterValidator(_unicode_text)]
TaskKind = Literal["practice", "mock", "paper"]
QuestionType = Literal["single", "multiple", "variable", "judgment", "written"]


class WritingLimits(BaseModel):
    word_limit: int | None = None
    self_max_score: int | None = None


class QuestionImage(BaseModel):
    id: str
    url: str
    alt: str


class Option(BaseModel):
    id: str
    text: str
    images: list[QuestionImage] = Field(default_factory=list)


class Material(BaseModel):
    id: str
    text: str
    images: list[QuestionImage]


class Question(WritingLimits):
    id: str
    question_type: QuestionType = "single"
    stem: str
    options: list[Option]
    images: list[QuestionImage]
    material: Material | None = None
    number: int | None = None


class Task(BaseModel):
    id: str
    title: str
    questions: list[Question]
    attempt_id: str | None = None
    kind: TaskKind = "practice"
    is_course_practice: bool = Field(default_factory=bool, exclude_if=lambda value: not value)
    started_at: AwareDatetime | None = None
    deadline: AwareDatetime | None = None
    server_now: AwareDatetime | None = None


class OpenTask(BaseModel):
    id: str
    title: str
    kind: TaskKind
    started_at: AwareDatetime | None
    deadline: AwareDatetime | None
    total: int
    answered: int
    hidden: bool


class TaskVisibility(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    hidden: bool


class OpenTasks(BaseModel):
    tasks: list[OpenTask]


class LearningHint(BaseModel):
    concept_id: str
    concept: str
    reason: str


class TodayResponse(BaseModel):
    task: Task | None
    learning: LearningHint | None = Field(default=None, exclude_if=lambda value: value is None)


class TaskResponse(BaseModel):
    task: Task


class PreviewQuestion(WritingLimits):
    qid: str
    question_type: QuestionType = "single"
    number: int
    stem: str
    module: str = "未分类"
    category: str = "未分类"
    topic: str = "未分类"
    status: Literal["new", "duplicate", "revised"]
    options: list[Option]
    answer: str
    reference_answer: str | None = None
    explanation: str = Field(description="纯文本；[[image:N]] 引用 explanation_images 中第 N 张图（从 1 开始）。")
    explanation_images: list[QuestionImage]
    material: Material | None
    images: list[QuestionImage]


class ImportPreview(BaseModel):
    id: str
    paper: str
    questions: list[PreviewQuestion]
    issues: list[str]


class ImportResult(BaseModel):
    added: int
    skipped: int
    revised: int


class QuestionSource(BaseModel):
    id: str
    material_id: str
    material_title: str
    page: int


class BankQuestion(WritingLimits):
    id: str
    question_type: QuestionType = "single"
    qid: str
    number: int
    paper: str
    stem: str
    module: str = "未分类"
    category: str = "未分类"
    topic: str = "未分类"
    sources: list[QuestionSource] = Field(default_factory=list)


class BankQuestionList(BaseModel):
    questions: list[BankQuestion]


class QuestionSelection(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    question_ids: list[Text] = Field(min_length=1)


class PracticeSelection(QuestionSelection):
    kind: TaskKind = "practice"
    duration_minutes: int | None = Field(default=None, ge=1, le=300)

    @model_validator(mode="after")
    def validate_duration(self):
        if self.kind != "mock" and self.duration_minutes is not None:
            raise ValueError("仅限时模考可设置时长。")
        return self


class ClassificationInput(QuestionSelection):
    module: Text
    category: Text
    topic: Text


class OutlineGroup(BaseModel):
    module: str
    category: str
    topics: list[str]


class Outline(BaseModel):
    groups: list[OutlineGroup]


class PracticeResult(BaseModel):
    task_id: str


class Submission(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    answers: dict[Text, Text]
    decision_versions: dict[Text, Annotated[int, Field(gt=0)]] = Field(
        default_factory=dict, description="已读取的全部决策版本。空对象表示该任务还没有草稿。"
    )


class SubmissionResult(BaseModel):
    attempt_id: str


class AnnotationInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    question_id: Text
    target: Literal["stem", "option"]
    option_id: Text | None = Field(description="题干传 null，选项传该题的选项 ID。")
    start: int | None = Field(ge=0, description="源字符串 UTF-16 起点（含）。整项标记传 null。")
    end: int | None = Field(ge=0, description="源字符串 UTF-16 终点（不含）。整项标记传 null。")
    quote: Text = Field(description="原文子串，跨图时保留完整 [[image:N]]。整项标记传空字符串。")
    note: Text = Field(description="个人括注，空字符串表示仅做标记。")


class Annotation(AnnotationInput):
    id: str


class AnnotationList(BaseModel):
    annotations: list[Annotation]


Confidence = Literal["unknown", "independent", "assisted", "guess"]
Mode = Literal["unknown", "independent", "assisted", "guess", "repeat"]
Outcome = Literal["correct", "wrong", "unanswered", "written"]


class DecisionInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    note: Text
    excluded: list[str]
    uncertain: list[str]
    confidence: Confidence
    seconds: int | None = Field(ge=0)
    choices: list[str]
    selected: Text | None
    version: int | None = Field(default=None, ge=0, description="新建传 0，编辑传上次读取的版本号。")


class Decision(DecisionInput):
    question_id: str
    version: int


class DecisionList(BaseModel):
    decisions: list[Decision]


class ClassifiedResult(BaseModel):
    question_type: QuestionType = "single"
    module: str
    category: str
    topic: str
    mode: Mode
    outcome: Outcome
    question_id: str


class WrittenAssessmentInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)
    score: float | None = Field(ge=0)
    reflection: Text = Field(max_length=20000)
    version: int = Field(ge=0)


class WrittenAssessment(WrittenAssessmentInput):
    assessed_at: AwareDatetime


class QuestionResult(ClassifiedResult, WritingLimits):
    correct_option_id: str | None
    reference_answer: str | None = None
    has_paper_answer: bool = False
    paper_page_ids: list[str] = Field(default_factory=list)
    self_assessment: WrittenAssessment | None = None
    explanation: str = Field(description="题源解析。[[image:N]] 引用本题解析数组的第 N 张图。")
    explanation_images: list[QuestionImage]


class PerformanceRow(ClassifiedResult):
    attempt_id: str
    task_id: str
    title: str
    day: date
    question_key: str
    number: int | None
    position: int
    stem: str
    points: int | None
    earned: int | None
    seconds: int | None
    changed: bool
    kind: Literal["practice", "mock", "paper"]


class Performance(BaseModel):
    today: date
    rows: list[PerformanceRow]


class AttemptScore(BaseModel):
    score: int | None
    max_score: int | None
    written_total: int = 0
    written_count: int = 0
    written_pending: int = 0


class AttemptSummary(AttemptScore):
    id: str
    task_id: str
    title: str
    submitted_at: AwareDatetime
    correct_count: int
    wrong_count: int
    unanswered_count: int
    kind: TaskKind = "practice"
    duration_seconds: int | None = None


class AttemptList(BaseModel):
    attempts: list[AttemptSummary]


class ReviewItem(BaseModel):
    question_id: str
    signals: list[str]
    evidence: list[str]
    prompt: str
    suggestion: str
    ai_prompt: str | None
    cause: str
    reflection: str
    version: int
    plan_item_id: str | None
    plan_day: date | None
    plan_status: Literal["todo", "done", "cancelled"] | None
    concept_id: str | None


class AttemptReview(BaseModel):
    source: Literal["rules", "local"]
    summary: str
    items: list[ReviewItem]


class Attempt(AttemptScore):
    id: str
    task_id: str
    answers: dict[str, str]
    review_status: Literal["not_started", "running", "ready", "failed"]
    review: AttemptReview | None
    review_error: str | None = None
    local_review_available: bool = False
    annotations: list[Annotation]
    decisions: list[Decision]
    results: list[QuestionResult]
    kind: TaskKind = "practice"
    duration_seconds: int | None = None
    study_time_recorded: bool = False
    study_time_overlap: bool = False


class ErrorResponse(BaseModel):
    code: str
    message: str
