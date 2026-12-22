import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import { selectFolderFiles, readFolderFiles } from '../../utils/folderFiles';

/**
 * State + submit logic for the project form (GitHub URL or local folder). On
 * success, navigates straight into the new project's workspace.
 */
export default function useProjectUpload() {
  const [mode, setModeState] = useState('github');
  const [githubUrl, setGithubUrl] = useState('');
  const [folder, setFolder] = useState(null);
  const [error, setError] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();

  const setMode = (next) => {
    setError(null);
    setModeState(next);
  };

  const handleUrlChange = (e) => setGithubUrl(e.target.value);

  const handleFolderChange = (e) => {
    setError(null);
    setFolder(selectFolderFiles(e.target.files));
    // Reset, so choosing the same folder again (after an edit) triggers a change.
    e.target.value = '';
  };

  const createFromUrl = () => {
    // Multipart body kept for the server's upload route; the requirements file is optional there.
    const formData = new FormData();
    formData.append('githubUrl', githubUrl);
    return api.uploadProject(formData);
  };

  const createFromFolder = async () => {
    const files = await readFolderFiles(folder.files).catch(() => {
      throw new Error('Could not read the files in this folder. Choose the folder again.');
    });
    return api.uploadFolder({ folderName: folder.folderName, files, skippedFiles: folder.skippedFiles });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (mode === 'github' ? !githubUrl : !folder?.files.length) return;

    setError(null);
    setIsLoading(true);
    try {
      const data = await (mode === 'github' ? createFromUrl() : createFromFolder());
      navigate(`/workspace/${data.projectId}`);
    } catch (err) {
      console.error('Error creating project:', err);
      setError(`Could not start the review: ${err.message || 'Is the server running?'}`);
    } finally {
      setIsLoading(false);
    }
  };

  return {
    mode,
    setMode,
    githubUrl,
    folder,
    error,
    isLoading,
    handleUrlChange,
    handleFolderChange,
    handleSubmit
  };
}
