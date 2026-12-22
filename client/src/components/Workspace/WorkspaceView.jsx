import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel, Group, Separator } from "react-resizable-panels";
import FileExplorer from './FileExplorer';
import CodeViewer from './CodeViewer';
import AIChat from './AIChat';
import Checklist from './Checklist';
import RequirementsCheck from './RequirementsCheck';
import SecondReview from './SecondReview';
import { FEATURES } from '../../features';
import { Layout, MessageSquare, CheckSquare, FileText, Code, Folder, FileCheck, Plus } from 'lucide-react';

// Right-panel tabs; hidden features stay in the code but get no tab.
const RIGHT_PANEL_TABS = [
  { id: 'review', label: 'Review', icon: CheckSquare, active: 'text-emerald-500 border-b-2 border-emerald-500 bg-emerald-500/5', enabled: true },
  { id: 'final', label: 'Final Review', icon: FileCheck, active: 'text-blue-500 border-b-2 border-blue-500 bg-blue-500/5', enabled: true },
  { id: 'chat', label: 'Socratic AI', icon: MessageSquare, active: 'text-blue-500 border-b-2 border-blue-500 bg-blue-500/5', enabled: FEATURES.socraticChat },
  { id: 'requirements', label: 'Requirements', icon: FileText, active: 'text-purple-500 border-b-2 border-purple-500 bg-purple-500/5', enabled: FEATURES.requirementsCheck },
].filter(t => t.enabled);

/**
 * The workspace layout. Three regions: file explorer, code viewer, and a right
 * panel that tabs between the two-agent review (with the reviewer's response),
 * the final review, and any enabled extra features (see features.js).
 *
 * Two layouts share the same regions: desktop uses resizable side-by-side panels;
 * mobile (< md) shows one region at a time with a bottom tab bar. The print
 * styles (see index.css) flatten everything so the right panel exports cleanly.
 *
 * All data/handlers arrive via props from useWorkspace; the only local state is
 * which right-panel tab and which mobile region is active.
 */
export default function WorkspaceView(props) {
  const [activeRightPanel, setActiveRightPanel] = useState('review'); // see RIGHT_PANEL_TABS
  const [activeMobileTab, setActiveMobileTab] = useState('explorer'); // 'explorer' | 'code' | 'panel'

  // Selecting a file should also surface the code region on mobile (where only
  // one region is visible at a time).
  const handleFileSelectOverride = (file, line, triggerAIChat) => {
    props.handleFileSelect(file, line, triggerAIChat);
    setActiveMobileTab('code');
  };

  // After a successful second review, show its result.
  const handleSubmitResponse = async (general) => {
    if (await props.runSecondReview(general)) setActiveRightPanel('final');
  };

  const renderFileExplorer = () => (
    <div className="flex flex-col h-full bg-card">
      <div className="p-4 border-b border-border font-semibold flex items-center gap-2 shrink-0">
        <Layout className="w-4 h-4 text-blue-500" />
        Project Files
        <Link
          to="/"
          className="ml-auto flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          New review
        </Link>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {props.fileTreeError && (
          <p role="alert" className="m-2 p-3 rounded-md border border-red-500/40 bg-red-500/10 text-sm text-red-400">
            {props.fileTreeError}
          </p>
        )}
        <FileExplorer tree={props.fileTree} activeFile={props.activeFile} onFileSelect={handleFileSelectOverride} />
      </div>
    </div>
  );

  const renderCodeViewer = () => (
    <div className="flex flex-col h-full bg-[#0d1117] min-w-0">
      {props.activeFile ? (
        <CodeViewer
          content={props.fileContent}
          filename={props.activeFile}
          selectedLine={props.selectedLine}
          jumpToLine={props.jumpToLine}
          onLineClick={props.handleLineClick}
          projectId={props.projectId}
        />
      ) : (
        <div className="flex-1 flex items-center justify-center text-muted-foreground p-4 text-center">
          Select a file from the explorer to begin review
        </div>
      )}
    </div>
  );

  const renderRightPanel = () => (
    <div className="flex flex-col h-full bg-card relative shadow-xl">
      <div className="flex border-b border-border bg-background/50 overflow-x-auto print:hidden shrink-0">
        {RIGHT_PANEL_TABS.map(({ id, label, icon: Icon, active }) => (
          <button
            key={id}
            className={`flex-1 py-3 px-2 font-medium text-xs flex flex-col items-center justify-center gap-1 transition-colors ${activeRightPanel === id ? active : 'text-muted-foreground hover:text-foreground'}`}
            onClick={() => setActiveRightPanel(id)}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-hidden relative">
        {FEATURES.socraticChat && activeRightPanel === 'chat' && (
          <AIChat
            messages={props.chatMessages}
            onSendMessage={props.handleSendMessage}
            selectedLine={props.selectedLine}
            activeFile={props.activeFile}
            isLoading={props.isChatLoading}
          />
        )}
        {activeRightPanel === 'review' && (
          <Checklist
            items={props.checklist}
            onToggle={props.toggleChecklistCategory}
            analysisResults={props.analysisResults}
            argumentLog={props.argumentLog}
            studentOverrides={props.studentOverrides}
            markAsNonIssue={props.markAsNonIssue}
            saveChecklistComment={props.saveChecklistComment}
            isAnalyzing={props.isAnalyzing}
            runAnalysis={props.runAnalysis}
            reviewError={props.reviewError}
            onFileSelect={handleFileSelectOverride}
            projectName={props.project?.groupName || props.project?.name || props.projectId}
            reviewerResponse={props.reviewerResponse}
            isRunningSecondReview={props.isRunningSecondReview}
            onSubmitResponse={handleSubmitResponse}
          />
        )}
        {activeRightPanel === 'final' && (
          <SecondReview
            secondReview={props.secondReview}
            reviewerResponse={props.reviewerResponse}
            isRunning={props.isRunningSecondReview}
            onViewCode={(file, line) => handleFileSelectOverride({ path: file }, line, false)}
          />
        )}
        {FEATURES.requirementsCheck && activeRightPanel === 'requirements' && (
          <RequirementsCheck
            key={props.project?._id || 'loading'}
            projectId={props.projectId}
            initialResults={props.project?.requirementsCheckResults}
          />
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* DESKTOP LAYOUT */}
      <div className="hidden md:flex flex-1 h-full w-full overflow-hidden print:!block print:!overflow-visible print:!h-auto">
        <Group direction="horizontal" className="flex-1 h-full w-full bg-background">
          <Panel defaultSize="20%" minSize="10%" maxSize="40%" className="border-r border-border print:hidden">
            {renderFileExplorer()}
          </Panel>
          <Separator className="w-2 bg-background flex items-center justify-center cursor-col-resize hover:bg-blue-500/20 transition-colors group print:hidden">
            <div className="w-1 h-8 rounded-full bg-border group-hover:bg-blue-500 transition-colors" />
          </Separator>
          <Panel defaultSize="50%" minSize="30%" className="print:hidden">
            {renderCodeViewer()}
          </Panel>
          <Separator className="w-2 bg-background flex items-center justify-center cursor-col-resize hover:bg-blue-500/20 transition-colors group print:hidden">
            <div className="w-1 h-8 rounded-full bg-border group-hover:bg-blue-500 transition-colors" />
          </Separator>
          <Panel defaultSize="30%" minSize="20%" maxSize="60%" className="border-l border-border print:!block print:!w-[100vw] print:!max-w-full print:![flex-basis:100%] print:shadow-none print:border-none print:!h-auto print:!overflow-visible">
            {renderRightPanel()}
          </Panel>
        </Group>
      </div>

      {/* MOBILE LAYOUT */}
      <div className="flex md:hidden flex-col flex-1 h-full w-full overflow-hidden bg-background">
        <div className="flex-1 overflow-hidden">
          {activeMobileTab === 'explorer' && renderFileExplorer()}
          {activeMobileTab === 'code' && renderCodeViewer()}
          {activeMobileTab === 'panel' && renderRightPanel()}
        </div>
        
        {/* BOTTOM NAVIGATION BAR */}
        <div className="flex border-t border-border bg-card shrink-0 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.1)] pb-safe">
          <button
            className={`flex-1 py-3 flex flex-col items-center justify-center gap-1 text-[10px] sm:text-xs font-medium transition-colors ${activeMobileTab === 'explorer' ? 'text-blue-500 bg-blue-500/10' : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'}`}
            onClick={() => setActiveMobileTab('explorer')}
          >
            <Folder className="w-5 h-5" />
            Explorer
          </button>
          <button
            className={`flex-1 py-3 flex flex-col items-center justify-center gap-1 text-[10px] sm:text-xs font-medium transition-colors border-x border-border ${activeMobileTab === 'code' ? 'text-blue-500 bg-blue-500/10' : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'}`}
            onClick={() => setActiveMobileTab('code')}
          >
            <Code className="w-5 h-5" />
            Code
          </button>
          <button
            className={`flex-1 py-3 flex flex-col items-center justify-center gap-1 text-[10px] sm:text-xs font-medium transition-colors ${activeMobileTab === 'panel' ? 'text-blue-500 bg-blue-500/10' : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'}`}
            onClick={() => setActiveMobileTab('panel')}
          >
            <Layout className="w-5 h-5" />
            Tools
          </button>
        </div>
      </div>
    </>
  );
}
