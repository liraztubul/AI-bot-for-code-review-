import { useState, useEffect, useCallback, useRef } from 'react';
import { io } from 'socket.io-client';
import { api, API_BASE_URL } from '../../services/api';
import { getProjectName } from '../../utils/github';
import { INITIAL_CHECKLIST, buildPerCriterionInput } from './workspaceConstants';

/**
 * Owns the review-session state for one project: the project metadata, the file
 * tree, the AI scorecard, and the checklist/override state — plus the logic to
 * persist changes and stay in sync via WebSockets.
 *
 * Design note: the persistence `fetch`es deliberately run *outside* the
 * `setState` updater functions. Updaters must be pure — React invokes them twice
 * under StrictMode, which previously fired every checklist/override PATCH twice.
 * Here we compute the next value from current state, set it, then persist it.
 *
 * @param {string} projectId
 */
export default function useProjectReview(projectId) {
  const [project, setProject] = useState(null);
  const [fileTree, setFileTree] = useState([]);
  const [fileTreeError, setFileTreeError] = useState(null); // shown in Project Files when the tree can't load
  const [analysisResults, setAnalysisResults] = useState([]);
  const [argumentLog, setArgumentLog] = useState(null); // first-review meta (which files were reviewed)
  const [studentOverrides, setStudentOverrides] = useState({});
  const [checklist, setChecklist] = useState(INITIAL_CHECKLIST);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [reviewerResponse, setReviewerResponse] = useState(null);
  const [secondReview, setSecondReview] = useState(null);
  const [isRunningSecondReview, setIsRunningSecondReview] = useState(false);
  const [reviewError, setReviewError] = useState(null); // why the last review (first or second) failed
  const reviewBusy = useRef(false); // blocks a double click before the state update renders

  // --- Initial load: file tree + project (independent so one failing is OK) ---
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;

    api.getTree(projectId)
      .then(tree => { if (!cancelled && Array.isArray(tree)) { setFileTree(tree); setFileTreeError(null); } })
      .catch(err => {
        console.error('Error fetching file tree:', err);
        if (!cancelled) setFileTreeError(err.message || 'Could not load the project files.');
      });

    api.getProject(projectId)
      .then(data => {
        if (cancelled || !data) return;
        setProject({ ...data, groupName: getProjectName(data) });
        if (data.analysisResults) setAnalysisResults(data.analysisResults);
        setArgumentLog(data.argumentLog ?? null);
        if (data.studentOverrides) setStudentOverrides(data.studentOverrides);
        setReviewerResponse(data.reviewerResponse ?? null);
        setSecondReview(data.secondReview ?? null);
        if (data.checkedChecklistIds) {
          setChecklist(prev => prev.map(item => ({
            ...item,
            checked: data.checkedChecklistIds.includes(item.id)
          })));
        }
      })
      .catch(err => console.error('Error fetching project:', err));

    return () => { cancelled = true; };
  }, [projectId]);

  // --- Live updates: reflect changes made elsewhere (other viewers, analyses) ---
  useEffect(() => {
    if (!projectId) return;
    const socket = io(API_BASE_URL);

    socket.on('connect', () => socket.emit('joinProject', projectId));

    socket.on('projectUpdated', (data) => {
      if (!data) return;
      if (Array.isArray(data.checkedChecklistIds)) {
        setChecklist(prev => prev.map(item => ({
          ...item,
          checked: data.checkedChecklistIds.includes(item.id)
        })));
      }
      if (data.studentOverrides) setStudentOverrides(data.studentOverrides);
      // Keep the scorecard and requirements result live too (previously missed,
      // so an analysis run elsewhere didn't show up in an open workspace).
      if (data.analysisResults) setAnalysisResults(data.analysisResults);
      if ('argumentLog' in data) setArgumentLog(data.argumentLog);
      // The server always sends the full project; a new first review resets these to null.
      if ('reviewerResponse' in data) setReviewerResponse(data.reviewerResponse);
      if ('secondReview' in data) setSecondReview(data.secondReview);
      setProject(prev => (prev ? { ...prev, ...data, groupName: prev.groupName } : prev));
    });

    return () => {
      socket.emit('leaveProject', projectId);
      socket.disconnect();
    };
  }, [projectId]);

  // --- Persistence helpers (run outside setState updaters) --------------------
  const persistChecklist = useCallback((nextChecklist) => {
    const checkedChecklistIds = nextChecklist.filter(i => i.checked).map(i => i.id);
    api.updateProject(projectId, { checkedChecklistIds })
      .catch(err => console.error('Error syncing checklist:', err));
  }, [projectId]);

  const persistOverrides = useCallback((nextOverrides) => {
    api.updateProject(projectId, { studentOverrides: nextOverrides })
      .catch(err => console.error('Error syncing overrides:', err));
  }, [projectId]);

  // --- Actions ----------------------------------------------------------------
  const toggleChecklistCategory = useCallback((id) => {
    const next = checklist.map(item => item.id === id ? { ...item, checked: !item.checked } : item);
    setChecklist(next);
    persistChecklist(next);
  }, [checklist, persistChecklist]);

  const markAsNonIssue = useCallback((categoryName) => {
    const current = studentOverrides[categoryName] || {};
    const next = { ...studentOverrides };

    if (current.isNonIssue) {
      // Un-mark: remove the flag but keep any comment the user wrote.
      const rest = { ...current };
      delete rest.isNonIssue;
      if (Object.keys(rest).length > 0) next[categoryName] = rest;
      else delete next[categoryName];
    } else {
      next[categoryName] = { ...current, isNonIssue: true };
    }

    setStudentOverrides(next);
    persistOverrides(next);
  }, [studentOverrides, persistOverrides]);

  const saveChecklistComment = useCallback((categoryName, comment) => {
    const next = { ...studentOverrides, [categoryName]: { ...(studentOverrides[categoryName] || {}), comment } };
    setStudentOverrides(next);
    persistOverrides(next);
  }, [studentOverrides, persistOverrides]);

  const runAnalysis = useCallback(async () => {
    if (!projectId || reviewBusy.current) return; // one review at a time (the server also answers 409)
    reviewBusy.current = true;
    setIsAnalyzing(true);
    setReviewError(null);
    try {
      // { analysisResults, argumentLog }; older servers returned the bare array
      const data = await api.analyze(projectId);
      setAnalysisResults(Array.isArray(data) ? data : data.analysisResults);
      setArgumentLog(Array.isArray(data) ? null : data.argumentLog);
      setReviewerResponse(null);
      setSecondReview(null);
    } catch (err) {
      console.error('Analysis failed:', err);
      setReviewError(`Analysis failed: ${err.message || 'Unknown error'}`);
    } finally {
      reviewBusy.current = false;
      setIsAnalyzing(false);
    }
  }, [projectId]);

  // Sends the general response + per-criterion notes; resolves true on success.
  const runSecondReview = useCallback(async (general) => {
    if (!projectId || reviewBusy.current) return false;
    reviewBusy.current = true;
    const body = { general: general || '', perCriterion: buildPerCriterionInput(studentOverrides) };
    setIsRunningSecondReview(true);
    setReviewError(null);
    try {
      const result = await api.secondReview(projectId, body);
      setReviewerResponse({ general: body.general.trim(), perCriterion: body.perCriterion });
      setSecondReview(result);
      return true;
    } catch (err) {
      console.error('Second review failed:', err);
      setReviewError(`Second review failed: ${err.message || 'Unknown error'}`);
      return false;
    } finally {
      reviewBusy.current = false;
      setIsRunningSecondReview(false);
    }
  }, [projectId, studentOverrides]);

  return {
    project,
    fileTree,
    fileTreeError,
    analysisResults,
    argumentLog,
    checklist,
    studentOverrides,
    isAnalyzing,
    runAnalysis,
    reviewError,
    reviewerResponse,
    secondReview,
    isRunningSecondReview,
    runSecondReview,
    toggleChecklistCategory,
    markAsNonIssue,
    saveChecklistComment,
  };
}
