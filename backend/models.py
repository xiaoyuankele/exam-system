from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator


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


class Question(BaseModel):
    id: str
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


class LearningHint(BaseModel):
    concept_id: str
    concept: str
    reason: str


class TodayResponse(BaseModel):
    task: Task | None
    learning: LearningHint | None = Field(default=None, exclude_if=lambda value: value is None)


class TaskResponse(BaseModel):
    task: Task


class PreviewQuestion(BaseModel):
    qid: str
    number: int
    stem: str
    status: Literal["new", "duplicate", "revised"]
    options: list[Option]
    answer: str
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


class BankQuestion(BaseModel):
    id: str
    qid: str
    number: int
    paper: str
    stem: str


class BankQuestionList(BaseModel):
    questions: list[BankQuestion]


class PracticeSelection(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    question_ids: list[str] = Field(min_length=1)


class PracticeResult(BaseModel):
    task_id: str


class Submission(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    answers: dict[str, str]


class SubmissionResult(BaseModel):
    attempt_id: str


class AnnotationInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    question_id: str
    target: Literal["stem", "option"]
    option_id: str | None = Field(description="题干传 null，选项传该题的选项 ID。")
    start: int | None = Field(ge=0, description="源字符串 UTF-16 起点（含）。整项标记传 null。")
    end: int | None = Field(ge=0, description="源字符串 UTF-16 终点（不含）。整项标记传 null。")
    quote: str = Field(description="原文子串，跨图时保留完整 [[image:N]]。整项标记传空字符串。")
    note: str = Field(description="个人括注，空字符串表示仅做标记。")

    @field_validator("question_id", "option_id", "quote", "note")
    @classmethod
    def require_unicode_text(cls, value: str | None) -> str | None:
        # JSON can carry a lone UTF-16 surrogate. SQLite TEXT requires valid Unicode.
        if value is not None:
            try:
                value.encode("utf-8")
            except UnicodeEncodeError as exc:
                raise ValueError("文本包含不完整的 Unicode 字符。") from exc
        return value


class Annotation(AnnotationInput):
    id: str


class AnnotationList(BaseModel):
    annotations: list[Annotation]


class QuestionResult(BaseModel):
    question_id: str
    correct_option_id: str
    outcome: Literal["correct", "wrong", "unanswered"]
    explanation: str = Field(description="题源解析。[[image:N]] 引用本题解析数组的第 N 张图。")
    explanation_images: list[QuestionImage]


class AttemptSummary(BaseModel):
    id: str
    task_id: str
    title: str
    submitted_at: AwareDatetime
    score: int
    max_score: int
    correct_count: int
    wrong_count: int
    unanswered_count: int


class AttemptList(BaseModel):
    attempts: list[AttemptSummary]


class Attempt(BaseModel):
    id: str
    task_id: str
    answers: dict[str, str]
    score: int
    max_score: int
    review_status: Literal["not_started", "running", "ready", "failed"]
    review: None
    annotations: list[Annotation]
    results: list[QuestionResult]


class ErrorResponse(BaseModel):
    code: str
    message: str
