import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';

/**
 * State + submit logic for the project form (GitHub URL only). On success,
 * navigates straight into the new project's workspace.
 */
export default function useProjectUpload() {
  const [githubUrl, setGithubUrl] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();

  const handleUrlChange = (e) => setGithubUrl(e.target.value);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!githubUrl) return;

    setIsLoading(true);
    try {
      // Multipart body kept for the server's upload route; the requirements file is optional there.
      const formData = new FormData();
      formData.append('githubUrl', githubUrl);

      const data = await api.uploadProject(formData);
      navigate(`/workspace/${data.projectId}`);
    } catch (error) {
      console.error('Error creating project:', error);
      alert(`Could not start the review: ${error.message || 'Is the server running?'}`);
    } finally {
      setIsLoading(false);
    }
  };

  return {
    githubUrl,
    isLoading,
    handleUrlChange,
    handleSubmit
  };
}
