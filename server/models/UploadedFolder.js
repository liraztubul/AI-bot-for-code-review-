const mongoose = require('mongoose');

/**
 * The code of a project uploaded from a local folder. Kept apart from Project so
 * the code is not sent along with every project update.
 */
const UploadedFolderSchema = new mongoose.Schema({
  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
    required: true,
    unique: true, // also indexes it
  },
  // Paths are relative to the chosen folder. `content` is not required: empty files are valid.
  files: [{ _id: false, path: String, content: String }],
  // Code files left out at upload: [{ path, reason }].
  skippedFiles: [{ _id: false, path: String, reason: String }]
}, { timestamps: true });

module.exports = mongoose.model('UploadedFolder', UploadedFolderSchema);
