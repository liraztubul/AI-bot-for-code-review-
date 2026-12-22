/**
 * Viewer routes — expose a project's files to the client. The URLs say "github",
 * but folder projects use them too (services/projectSource.js picks the source).
 *
 * The browser never calls GitHub directly: it goes through here so the server's
 * GitHub token (higher rate limit) is used and binary files can be proxied.
 * Mounted at /api/projects.
 */
const express = require('express');
const router = express.Router();
const Project = require('../models/Project');
const { loadFlatTree, loadFile } = require('../services/projectSource');

// API Endpoint to get the file tree
router.get('/:projectId/github/tree', async (req, res) => {
  try {
    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    // Flat tree, relative to the review root
    const flatTree = await loadFlatTree(project);
    if (flatTree.error) return res.status(flatTree.status).json({ error: flatTree.error });

    // Convert flat tree to nested structure
    const tree = [];
    const map = {};

    flatTree.forEach(item => {
      const parts = item.path.split('/');
      const name = parts.pop();
      const parentPath = parts.join('/');

      const node = {
        name,
        path: item.path,
        type: item.type === 'tree' ? 'folder' : 'file',
        size: item.size
      };
      if (node.type === 'folder') node.children = [];

      map[item.path] = node;

      if (parentPath === '') {
        tree.push(node); // top-level entry
      } else if (map[parentPath]) {
        map[parentPath].children.push(node);
      }
    });

    res.json(tree);
  } catch (error) {
    console.error('GitHub API error (tree):', error);
    res.status(error.status || 500).json({ error: error.message || 'Failed to fetch GitHub repository data' });
  }
});

// API Endpoint to get file content or proxy binary files (like images)
router.get('/:projectId/github/file', async (req, res) => {
  try {
    const { path: filePath } = req.query;
    if (!filePath) return res.status(400).json({ error: 'path is required' });

    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const file = await loadFile(project, filePath);
    if (file.error) return res.status(file.status).json({ error: file.error });

    res.setHeader('Content-Type', file.contentType);
    res.send(file.content);
  } catch (error) {
    console.error('GitHub API error (file):', error);
    res.status(error.status || 500).json({ error: error.message || 'Failed to fetch file content' });
  }
});

module.exports = router;
