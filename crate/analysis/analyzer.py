"""Audio analysis using Essentia - BPM, key, and optional ML-based genre/mood detection."""

from __future__ import annotations

import json
import logging
import os
import warnings
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"
os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
os.environ["ABSL_MIN_LOG_LEVEL"] = "3"
warnings.filterwarnings("ignore", category=DeprecationWarning)
logging.getLogger("essentia").setLevel(logging.ERROR)
logging.getLogger("tensorflow").setLevel(logging.ERROR)
logging.getLogger("absl").setLevel(logging.ERROR)

from essentia.standard import (
    KeyExtractor,
    MonoLoader,
    RhythmExtractor2013,
)

KEY_SHORT_MAP = {
    "C": "C",
    "C#": "Cs",
    "Db": "Db",
    "D": "D",
    "D#": "Ds",
    "Eb": "Eb",
    "E": "E",
    "F": "F",
    "F#": "Fs",
    "Gb": "Gb",
    "G": "G",
    "G#": "Gs",
    "Ab": "Ab",
    "A": "A",
    "A#": "As",
    "Bb": "Bb",
    "B": "B",
}

SCALE_SHORT_MAP = {
    "major": "maj",
    "minor": "min",
}


@dataclass
class AnalysisResult:
    bpm: int
    key: str
    scale: str
    key_strength: float
    genre_tags: list[str] = field(default_factory=list)
    mood_tags: list[str] = field(default_factory=list)
    instrument_tags: list[str] = field(default_factory=list)
    is_instrumental: bool = False
    is_vocal: bool = False
    is_acoustic: bool = False
    is_aggressive: bool = False
    is_speech: bool = False
    music_confidence: float = 1.0

    @property
    def key_short(self) -> str:
        """Short key notation for filenames, e.g. 'Cmaj', 'Amin'."""
        note = KEY_SHORT_MAP.get(self.key, self.key)
        sc = SCALE_SHORT_MAP.get(self.scale, self.scale)
        return f"{note}{sc}"

    @property
    def key_full(self) -> str:
        """Full key notation for display, e.g. 'C major', 'A minor'."""
        return f"{self.key} {self.scale}"


def _ml_models_dir() -> Path:
    from crate.index.db import get_crate_dir

    return get_crate_dir() / "models"

_MODELS_BASE = "https://essentia.upf.edu/models"
_DISCOGS_EFFNET_URL = f"{_MODELS_BASE}/feature-extractors/discogs-effnet/discogs-effnet-bs64-1.pb"
_GENRE_MODEL_URL = f"{_MODELS_BASE}/classification-heads/genre_discogs400/genre_discogs400-discogs-effnet-1.pb"
_GENRE_META_URL = f"{_MODELS_BASE}/classification-heads/genre_discogs400/genre_discogs400-discogs-effnet-1.json"
_MOOD_THEME_URL = f"{_MODELS_BASE}/classification-heads/mtg_jamendo_moodtheme/mtg_jamendo_moodtheme-discogs-effnet-1.pb"
_MOOD_THEME_META_URL = f"{_MODELS_BASE}/classification-heads/mtg_jamendo_moodtheme/mtg_jamendo_moodtheme-discogs-effnet-1.json"
_VOICE_INSTRUMENTAL_URL = f"{_MODELS_BASE}/classification-heads/voice_instrumental/voice_instrumental-discogs-effnet-1.pb"
_INSTRUMENT_URL = f"{_MODELS_BASE}/classification-heads/mtg_jamendo_instrument/mtg_jamendo_instrument-discogs-effnet-1.pb"
_INSTRUMENT_META_URL = f"{_MODELS_BASE}/classification-heads/mtg_jamendo_instrument/mtg_jamendo_instrument-discogs-effnet-1.json"
_ACOUSTIC_URL = f"{_MODELS_BASE}/classification-heads/mood_acoustic/mood_acoustic-discogs-effnet-1.pb"
_AGGRESSIVE_URL = f"{_MODELS_BASE}/classification-heads/mood_aggressive/mood_aggressive-discogs-effnet-1.pb"


def _clean_genre_label(label: str) -> str:
    """Convert Discogs label format to readable genre.

    'Electronic---House' -> 'House'
    'Hip Hop---Boom Bap' -> 'Boom Bap'
    'Pop' -> 'Pop'
    """
    if "---" in label:
        return label.split("---", 1)[1]
    return label


def _download_model(url: str) -> Path:
    """Download a model file if not already cached."""
    filename = url.rsplit("/", 1)[-1]
    models_dir = _ml_models_dir()
    dest = models_dir / filename
    if dest.exists():
        return dest
    models_dir.mkdir(parents=True, exist_ok=True)
    import urllib.request

    urllib.request.urlretrieve(url, dest)
    return dest


def _load_audio(path: Path, sample_rate: int = 44100) -> np.ndarray:
    loader = MonoLoader(filename=str(path), sampleRate=sample_rate)
    return loader()


def analyze_bpm_key(audio_path: Path) -> AnalysisResult:
    """Analyze BPM and musical key using standard Essentia algorithms."""
    from essentia.standard import FrameGenerator

    audio = _load_audio(audio_path, sample_rate=44100)

    rhythm_extractor = RhythmExtractor2013(method="multifeature")
    bpm, ticks, confidence, _estimates, _intervals = rhythm_extractor(audio)

    key_extractor = KeyExtractor(profileType="edma")
    key, scale, strength = key_extractor(audio)

    # Speech/non-music detection using multiple signals
    is_speech = False
    music_conf = 1.0

    frames = list(FrameGenerator(audio, frameSize=2048, hopSize=1024))
    if frames:
        energies = [float(np.sum(f ** 2)) for f in frames]
        mean_energy = np.mean(energies)

        if mean_energy < 1e-8:
            is_speech = True
            music_conf = 0.0
        else:
            silent = sum(1 for e in energies if e < 0.0001)
            silent_ratio = silent / len(frames)
            energy_cv = float(np.std(energies) / mean_energy)
            duration = len(audio) / 44100

            # Mostly silent audio with high energy variance
            if silent_ratio > 0.6 and energy_cv > 2.0:
                is_speech = True
                music_conf = round(1.0 - silent_ratio, 3)

            # Negative BPM confidence – rhythm extractor found no plausible beat
            elif confidence < 0:
                is_speech = True
                music_conf = 0.0

            # No rhythmic structure detected (BPM confidence 0, very few ticks)
            elif confidence < 0.5 and len(ticks) < 10:
                is_speech = True
                music_conf = round(float(confidence), 3)

            # Very short audio with weak rhythm
            elif duration < 5.0 and confidence < 1.0 and len(ticks) < 15:
                is_speech = True
                music_conf = round(float(confidence), 3)

    return AnalysisResult(
        bpm=round(bpm),
        key=key,
        scale=scale,
        key_strength=round(float(strength), 3),
        is_speech=is_speech,
        music_confidence=music_conf,
    )


def _check_tf_available() -> bool:
    try:
        import essentia.standard as es

        return hasattr(es, "TensorflowPredictEffnetDiscogs")
    except Exception:
        return False


def _suppress_essentia_logging() -> None:
    """Suppress Essentia's internal INFO logging for TF model loads."""
    try:
        import essentia

        essentia.log.infoActive = False
        essentia.log.warningActive = False
    except Exception:
        pass


_model_cache: dict[str, object] = {}
_meta_cache: dict[str, list[str]] = {}


def _get_model(url: str, cls_name: str, **kwargs):
    """Load a TF model once and cache it for reuse."""
    if url not in _model_cache:
        from essentia.standard import TensorflowPredictEffnetDiscogs, TensorflowPredict2D

        model_path = _download_model(url)
        cls = TensorflowPredictEffnetDiscogs if cls_name == "effnet" else TensorflowPredict2D
        _model_cache[url] = cls(graphFilename=str(model_path), **kwargs)
    return _model_cache[url]


def _get_classes(meta_url: str) -> list[str]:
    """Load class labels once and cache them."""
    if meta_url not in _meta_cache:
        meta_path = _download_model(meta_url)
        with open(meta_path) as f:
            _meta_cache[meta_url] = json.load(f).get("classes", [])
    return _meta_cache[meta_url]


def analyze_genre_mood(audio_path: Path, result: AnalysisResult) -> AnalysisResult:
    """Enrich an AnalysisResult with ML-based genre, mood, instrument, and character predictions.

    Requires essentia-tensorflow to be installed (pip install beats-cli[ml]).
    Models are downloaded automatically on first use (~200 MB total).
    All models are cached after first load for fast batch processing.
    """
    if not _check_tf_available():
        return result

    _suppress_essentia_logging()

    audio_16k = _load_audio(audio_path, sample_rate=16000)

    embedding_model = _get_model(
        _DISCOGS_EFFNET_URL, "effnet", output="PartitionedCall:1"
    )
    embeddings = embedding_model(audio_16k)

    # Genre classification (top-3 from Discogs 400 labels)
    genre_model = _get_model(
        _GENRE_MODEL_URL, "2d",
        input="serving_default_model_Placeholder",
        output="PartitionedCall:0",
    )
    genre_preds = genre_model(embeddings)
    avg_preds = np.mean(genre_preds, axis=0)

    genre_classes = _get_classes(_GENRE_META_URL)
    if genre_classes:
        top_indices = np.argsort(avg_preds)[-5:][::-1]
        seen: set[str] = set()
        for i in top_indices:
            if avg_preds[i] < 0.1:
                break
            label = _clean_genre_label(genre_classes[i])
            if label not in seen:
                seen.add(label)
                result.genre_tags.append(label)
            if len(result.genre_tags) >= 3:
                break

    # Mood/theme classification (56 labels from MTG-Jamendo)
    mood_model = _get_model(_MOOD_THEME_URL, "2d")
    mood_preds = mood_model(embeddings)
    avg_mood = np.mean(mood_preds, axis=0)

    mood_classes = _get_classes(_MOOD_THEME_META_URL)
    if mood_classes:
        top_mood_indices = np.argsort(avg_mood)[-8:][::-1]
        result.mood_tags = [
            mood_classes[i]
            for i in top_mood_indices
            if avg_mood[i] > 0.05
        ]

    # Voice/instrumental detection
    voice_model = _get_model(_VOICE_INSTRUMENTAL_URL, "2d", output="model/Softmax")
    voice_preds = voice_model(embeddings)
    avg_voice = np.mean(voice_preds, axis=0)
    if len(avg_voice) >= 2 and avg_voice[0] > 0.7:
        result.is_instrumental = True
    elif len(avg_voice) >= 2 and avg_voice[1] > 0.7:
        result.is_vocal = True

    # Instrument detection (40 labels from MTG-Jamendo)
    inst_model = _get_model(_INSTRUMENT_URL, "2d")
    inst_preds = inst_model(embeddings)
    avg_inst = np.mean(inst_preds, axis=0)

    inst_classes = _get_classes(_INSTRUMENT_META_URL)
    if inst_classes:
        top_inst_indices = np.argsort(avg_inst)[-5:][::-1]
        result.instrument_tags = [
            inst_classes[i]
            for i in top_inst_indices
            if avg_inst[i] > 0.1
        ]

    # Acoustic/Electronic detection
    acoustic_model = _get_model(_ACOUSTIC_URL, "2d", output="model/Softmax")
    acoustic_preds = acoustic_model(embeddings)
    avg_acoustic = np.mean(acoustic_preds, axis=0)
    if len(avg_acoustic) >= 2 and avg_acoustic[0] > 0.7:
        result.is_acoustic = True

    # Mood Aggressive detection
    aggressive_model = _get_model(_AGGRESSIVE_URL, "2d", output="model/Softmax")
    aggressive_preds = aggressive_model(embeddings)
    avg_aggressive = np.mean(aggressive_preds, axis=0)
    if len(avg_aggressive) >= 2 and avg_aggressive[0] > 0.7:
        result.is_aggressive = True

    return result


def analyze(audio_path: Path, use_ml: bool = True) -> AnalysisResult:
    """Full analysis pipeline: BPM, key, and optionally genre/mood via ML models."""
    result = analyze_bpm_key(audio_path)
    if use_ml:
        result = analyze_genre_mood(audio_path, result)
    if result.is_speech:
        result.bpm = 0
        result.key = ""
        result.scale = ""
        result.key_strength = 0.0
        result.instrument_tags = []
    return result
