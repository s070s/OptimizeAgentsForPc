# ML evaluation

Applies to: scikit-learn 1.9 documentation (TunedThresholdClassifierCV, FrozenEstimator and temperature calibration need a recent 1.x; check the installed version). Related: [Python data stack](python-data.md), [Python](../software/python.md), [testing](../cross-cutting/testing.md), [reliability and observability](../cross-cutting/reliability-observability.md)

## Correctness
- Split into train and test first, before any preprocessing; the test set is used once for the final estimate. "Never call `fit` on the test data." [common pitfalls](https://scikit-learn.org/stable/common_pitfalls.html#data-leakage)
- Tune hyperparameters with cross-validation on the training set, not on the test set: otherwise test-set knowledge leaks into the model and the score no longer measures generalisation. [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-evaluating-estimator-performance)
- Put every fitted step (scaler, imputer, encoder, feature selection) inside a `Pipeline` so it is refit on each training fold. Fitting `SelectKBest` on all data before splitting turned chance-level accuracy (0.5) into 0.76. [leakage in preprocessing](https://scikit-learn.org/stable/common_pitfalls.html#data-leakage-during-pre-processing)
- Apply the same fitted transform to test and production data: `fit_transform` on train, `transform` on test. A scaler skipped at predict time raised MSE from 0.90 to 62.80 in the docs example. [inconsistent preprocessing](https://scikit-learn.org/stable/common_pitfalls.html#inconsistent-preprocessing)
- Time-ordered data: use `TimeSeriesSplit` (training always precedes the test fold) and do not shuffle; shuffling gives inflated validation scores. [time series split](https://scikit-learn.org/stable/modules/cross_validation.html#time-series-split)
- Samples from the same subject, device, patient or experiment must not appear in both train and test: use `GroupKFold` (or `StratifiedGroupKFold`) with `groups=`. [group k-fold](https://scikit-learn.org/stable/modules/cross_validation.html#group-k-fold)
- Duplicates and near-duplicates across splits are leakage; give duplicates a shared group id (or deduplicate before splitting) and split by group. [group k-fold](https://scikit-learn.org/stable/modules/cross_validation.html#group-k-fold)
- Target leakage: any feature unavailable at prediction time, or computed from the label, must be removed; build features only from information that exists at prediction time (the i.i.d. and time assumptions: [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-iterators-for-i-i-d-data)).
- Classification with imbalanced classes: stratify (`train_test_split(stratify=y)`, `StratifiedKFold`) so each fold keeps class proportions. [StratifiedKFold](https://scikit-learn.org/stable/modules/cross_validation.html#stratified-k-fold)
- `train_test_split` requires `shuffle=True` when `stratify` is given; set `random_state` to an int for a reproducible split. [train_test_split](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html)
- KFold does not shuffle by default; shuffle when row order is arbitrary but contiguous classes would bias folds, never when order is time. [shuffling](https://scikit-learn.org/stable/modules/cross_validation.html#a-note-on-shuffling)
- Select the decision threshold on validation data (or inside training CV), never on the test set; the default 0.5 (or `decision_function > 0`) is an arbitrary cut-off. [threshold tuning](https://scikit-learn.org/stable/modules/classification_threshold.html#post-tuning-the-decision-threshold)
- `TunedThresholdClassifierCV` tunes the threshold with internal 5-fold stratified CV by default; with `cv="prefit"` use a new validation set, never the training data. [internal CV](https://scikit-learn.org/stable/modules/classification_threshold.html#important-notes-regarding-the-internal-cross-validation)
- Pass the class of interest to scorers (`make_scorer(f1_score, pos_label=...)`); the default scoring of threshold tuning is balanced accuracy, so name a metric that fits the use case. [threshold options](https://scikit-learn.org/stable/modules/classification_threshold.html#options-to-tune-the-decision-threshold)
- Calibrate probabilities on data the classifier was not trained on; `CalibratedClassifierCV` does this with cross-validation. Calibrating on training data pushes probabilities toward 0 and 1. [calibration](https://scikit-learn.org/stable/modules/calibration.html#calibrating-a-classifier)
- Compare against a baseline first: `DummyClassifier` (`most_frequent`, `prior`, `stratified`, `uniform`, `constant`) or `DummyRegressor`; a model must beat it on the chosen metric. [DummyClassifier](https://scikit-learn.org/stable/modules/generated/sklearn.dummy.DummyClassifier.html)
- Reproducibility: create one `RandomState` (or pass ints) at the top of the program and give it to every `random_state`; avoid `np.random.seed`. [reproducible results](https://scikit-learn.org/stable/common_pitfalls.html#getting-reproducible-results-across-multiple-executions)
- For estimators in CV pass a `RandomState` instance or `None` so each fold gets different randomness; for splitters pass an int so folds are comparable across calls. [general recommendations](https://scikit-learn.org/stable/common_pitfalls.html#general-recommendations)
- State which `random_state` types were used when reporting results; they change what the numbers mean. [general recommendations](https://scikit-learn.org/stable/common_pitfalls.html#general-recommendations)
- To avoid refitting while changing a threshold or calibrating, wrap the fitted model in `FrozenEstimator` (`FixedThresholdClassifier(FrozenEstimator(est))`). [fixed threshold](https://scikit-learn.org/stable/modules/classification_threshold.html)
- Keep a validation split separate from the test split only when CV is too costly; a plain validation set reduces training data and its result depends on one random pair. [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-evaluating-estimator-performance)
- Report the scoring function that matches the target (mean, median, quantile, class probabilities) and use the same function for training and evaluation. [choosing a metric](https://scikit-learn.org/stable/modules/model_evaluation.html#gneiting2009)

## Performance
- Metric choice follows what the problem settles: with imbalanced classes accuracy is inflated by predicting the majority class; use balanced accuracy (drops to `1/n_classes` for a majority-class predictor), precision, recall, F-beta or average precision. [balanced accuracy](https://scikit-learn.org/stable/modules/model_evaluation.html#balanced-accuracy-score)
- Precision, recall and F-measures need an explicit `average=` for multiclass and a `zero_division=` policy; "macro" is the mean of per-class F-scores. [precision, recall, F](https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures)
- For rare positives, average precision (random baseline = the positive fraction) reads the minority class directly; it does not interpolate. [average precision](https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures)
- ROC AUC needs probabilities or `decision_function` scores of the positive class (`predict_proba(X)[:, 1]`), not hard labels; multiclass needs one-vs-rest or one-vs-one plus an `average`. [ROC AUC](https://scikit-learn.org/stable/modules/model_evaluation.html#receiver-operating-characteristic-roc)
- Log loss and Brier score evaluate probabilities and need `predict_proba`; a lower Brier loss does not by itself mean a better calibrated model. [calibration curves](https://scikit-learn.org/stable/modules/calibration.html#calibration-curves)
- Judge calibration with a reliability curve (`CalibrationDisplay.from_estimator`), on held-out data. [calibration curves](https://scikit-learn.org/stable/modules/calibration.html#calibration-curves)
- Sigmoid calibration suits small samples; isotonic needs enough data (docs: roughly more than 1000 samples), overfits otherwise, and introduces ties that can change ROC AUC. [isotonic](https://scikit-learn.org/stable/modules/calibration.html#isotonic)
- F1 of a set of exclusively true negatives returns 0 with an `UndefinedMetricWarning` by default; set `zero_division` deliberately. [precision, recall, F](https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures)
- `average_precision_score` does not interpolate, while `auc` on a curve interpolates linearly (trapezoid); do not mix the two when comparing models. [average precision](https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures)
- `neg_brier_score` and `neg_log_loss` scorers need `predict_proba` support from the estimator. [Brier score](https://scikit-learn.org/stable/modules/model_evaluation.html#brier-score-loss)
- Several metrics at once: pass a list or dict of scorers to `scoring` (multimetric) instead of re-running the CV. [multimetric scoring](https://scikit-learn.org/stable/modules/model_evaluation.html#multimetric-scoring)
- `CalibratedClassifierCV(ensemble=False)` trains one calibrator on `cross_val_predict` out-of-fold predictions: smaller and faster to predict, usually slightly less accurate than `ensemble=True`. [calibration usage](https://scikit-learn.org/stable/modules/calibration.html#usage)
- Scorers follow "higher is better"; losses are exposed with `neg_` (for example `neg_brier_score`). Use `get_scorer_names()` for valid names. [scoring parameter](https://scikit-learn.org/stable/modules/model_evaluation.html#scoring-parameter)
- Permutation test (`permutation_test_score`) costs `(n_permutations + 1) * n_cv` fits; docs advise more than 100 permutations. [permutation test](https://scikit-learn.org/stable/modules/cross_validation.html#permutation-test-score)

- Pre-rounded or pre-binned metrics hide variance: report the mean and spread of CV scores, not a single fold. [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#computing-cross-validated-metrics)
- Loss-type metrics can be wrapped with `make_scorer(..., greater_is_better=False)` so search and CV maximise correctly. [scoring callable](https://scikit-learn.org/stable/modules/model_evaluation.html#scoring-callable)

## Security
- Never load a model saved with `pickle`/`joblib` from an untrusted source: unpickling runs arbitrary code. [pickle](https://docs.python.org/3/library/pickle.html)
- Training data pulled from users or the web is untrusted input: validate schema and ranges before fitting. See [security](../cross-cutting/security.md).
- Do not log or ship raw personal data used as features; other data-handling rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Test score far above production score | High | Preprocessing or feature selection fit on all data; tuning on test | `Pipeline`, split first, tune with CV [pitfalls](https://scikit-learn.org/stable/common_pitfalls.html#data-leakage) |
| Cross-validation score unrealistically high | High | Related rows (same group, duplicates, future rows) across folds | Group or time-aware splitter [CV iterators](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-iterators-for-i-i-d-data) |
| 99% accuracy, model finds no positives | High | Imbalanced classes with a majority-class predictor | Balanced accuracy, recall/precision, AP; compare to `DummyClassifier` [balanced accuracy](https://scikit-learn.org/stable/modules/model_evaluation.html#balanced-accuracy-score) |
| MSE or error far worse at predict time | High | Test data not transformed with the fitted scaler | Pipeline or `transform` [pitfalls](https://scikit-learn.org/stable/common_pitfalls.html#inconsistent-preprocessing) |
| Results change every run | Medium | `random_state=None` or unset in an estimator, splitter or `train_test_split` | Pass an int, or one `RandomState(<int>)` created at program start [randomness](https://scikit-learn.org/stable/common_pitfalls.html#controlling-randomness) |
| Folds differ between two `cv.split` calls | Medium | Splitter built with a `RandomState` instance | Pass an int to the splitter [CV splitters](https://scikit-learn.org/stable/common_pitfalls.html#cv-splitters) |
| `ValueError` from `train_test_split` with `shuffle=False` and `stratify` set | Low | Stratification requires shuffling | Remove `stratify` or enable shuffle [train_test_split](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html) |
| Probabilities too close to 0 and 1 after calibration | Medium | Calibrator fit on the classifier's training data | Calibrate with CV or held-out data [calibration](https://scikit-learn.org/stable/modules/calibration.html#calibrating-a-classifier) |
| `InvalidParameterError` for `scoring=` | Low | Unknown scorer name | `sklearn.metrics.get_scorer_names()` [scoring](https://scikit-learn.org/stable/modules/model_evaluation.html#scoring-parameter) |
| Metric looks great in-sample (0.88) but internal CV says 0.86 | Medium | Scoring on the data used to tune the threshold | Final score on an untouched test set [threshold](https://scikit-learn.org/stable/modules/classification_threshold.html#important-notes-regarding-the-internal-cross-validation) |
| AUC changed after isotonic calibration | Low | Isotonic creates ties | Use sigmoid if ranking must be preserved [isotonic](https://scikit-learn.org/stable/modules/calibration.html#isotonic) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `scaler.fit(X)` then split | Split, then `Pipeline(scaler, model)` | Test statistics leak into training |
| Tuning on the test set until it looks good | Tune with CV on train; test once | Test score stops measuring generalisation |
| Picking the threshold on test data | `TunedThresholdClassifierCV` / validation set | Overfits the test set |
| Accuracy for rare-event problems | Recall/precision/AP/balanced accuracy plus a baseline | Majority class gets high accuracy |
| Random `KFold(shuffle=True)` on time series or grouped rows | `TimeSeriesSplit`, `GroupKFold` | Future or same-group rows in training |
| Reporting one split's score | CV mean and spread, state the splitter | Result depends on one random split |
| `np.random.seed` for sklearn code | One `RandomState`/int passed to every `random_state` | Documented recommendation; avoids hidden global state |
| Predicting with hard labels for AUC/log loss | `predict_proba` / `decision_function` | Metrics need scores |
| No baseline | Compare with `DummyClassifier`/`DummyRegressor` | Cannot tell if the model learned anything |

## Edge cases
- Functional: with `random_state=<int>` in an estimator every CV fold reuses the same randomness; pass a `RandomState` instance or `None` to vary it per fold. [randomness](https://scikit-learn.org/stable/common_pitfalls.html#common-pitfalls-and-subtleties)
- Functional: cloning an estimator holding a `RandomState` instance gives clones only "in the statistical sense"; `GridSearchCV` clones internally. [cloning](https://scikit-learn.org/stable/common_pitfalls.html#common-pitfalls-and-subtleties)
- Functional: with `CalibratedClassifierCV(ensemble=True)` every class must appear in each train and test fold, otherwise calibrators are ineffective. [calibration usage](https://scikit-learn.org/stable/modules/calibration.html#usage)
- Functional: temperature scaling does not change the argmax, so accuracy is unchanged. [temperature scaling](https://scikit-learn.org/stable/modules/calibration.html#temperature-scaling)
- Functional: `DummyClassifier(strategy="stratified"/"uniform")` is random; set `random_state`. [DummyClassifier](https://scikit-learn.org/stable/modules/generated/sklearn.dummy.DummyClassifier.html)
- Functional: an integer `cv` with a classifier uses `StratifiedKFold`. [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#computing-cross-validated-metrics)
- Non-functional: reproducibility needs the seed, the library versions (scikit-learn, NumPy, pandas) and the data version recorded together; see [Python data stack](python-data.md) for NumPy stream compatibility. [NumPy Generator](https://numpy.org/doc/stable/reference/random/generator.html)
- Non-functional: a fixed seed reproduces results within one version only; NumPy's `Generator` gives no cross-version stream guarantee. [Generator](https://numpy.org/doc/stable/reference/random/generator.html)
- Non-functional: nested cross-validation (an inner search inside an outer CV) keeps outer test folds out of tuning. [nested vs non-nested CV](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-and-model-selection)
- UX/UI: report metrics with the class of interest, the positive label and the threshold used; a bare "accuracy" hides the failure mode. [model evaluation](https://scikit-learn.org/stable/modules/model_evaluation.html)
- Architecture: persist the whole fitted `Pipeline` (preprocessing + model + threshold wrapper) as one artifact so serving applies the same transforms. [common pitfalls](https://scikit-learn.org/stable/common_pitfalls.html#inconsistent-preprocessing)

## Verify
- Evaluate the whole pipeline with `cross_val_score(pipeline, X_train, y_train, cv=...)` and compare with `DummyClassifier`'s score under the same `scoring`. [cross-validation](https://scikit-learn.org/stable/modules/cross_validation.html#computing-cross-validated-metrics)
- `permutation_test_score` gives a p-value for whether the model beats chance; a high p-value means no real dependency or an underfit model. [permutation test](https://scikit-learn.org/stable/modules/cross_validation.html#permutation-test-score)
- Assert that no row id (or group id) appears in both train and test index sets, and that class counts per fold are as expected. [stratified k-fold](https://scikit-learn.org/stable/modules/cross_validation.html#stratified-k-fold)
- Fix `random_state` in tests, run twice and assert identical metrics. [randomness](https://scikit-learn.org/stable/common_pitfalls.html#controlling-randomness)
- Plot a calibration curve on held-out data before and after calibration. [calibration curves](https://scikit-learn.org/stable/modules/calibration.html#calibration-curves)
- Inspect `TunedThresholdClassifierCV.best_score_` against a score on an untouched test set. [threshold tuning](https://scikit-learn.org/stable/modules/classification_threshold.html#tunedthresholdclassifiercv-tuning-on-training-data-via-internal-cv)
