package com.solo.app.bridge

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import com.solo.app.utils.SecurityUtils
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class CreateNoteResult(
    val id: String,
    val htmlPath: String
)

data class PcmAudio(
    val samples: ByteArray,
    val sampleRate: Int
)

class FileSystemManager(
    private val context: Context,
    private val prefs: SharedPreferences
) {
    private var rootFolder: File? = null

    fun setRootFolder(path: String) {
        val folder = File(path)
        if (folder.exists() && folder.isDirectory) {
            rootFolder = folder
        }
    }

    fun getRootFolderPath(): String? = rootFolder?.absolutePath

    fun openFile(relativePath: String): String {
        val file = resolveAndValidate(relativePath)
        if (!file.exists()) throw IllegalArgumentException("File not found: $relativePath")
        
        // Check if it's a PDF file
        if (file.name.endsWith(".pdf")) {
            // Read PDF as binary data and convert to Base64
            val fileBytes = file.readBytes()
            val base64Content = Base64.encodeToString(fileBytes, Base64.NO_WRAP)
            return base64Content
        } else {
            // Handle as text file (HTML, JSON, etc.)
            return file.readText(Charsets.UTF_8)
        }
    }

    fun updateFile(relativePath: String, content: String) {
        val file = resolveAndValidate(relativePath)
        file.parentFile?.mkdirs()
        
        // Check if it's a PDF file
        if (file.name.endsWith(".pdf")) {
            // Decode base64 content and write as binary data
            val fileBytes = Base64.decode(content, Base64.NO_WRAP)
            file.writeBytes(fileBytes)
        } else {
            // Handle as text file (HTML, JSON, etc.)
            file.writeText(content, Charsets.UTF_8)
        }
    }

    fun updateMetadata(relativePath: String, metadataJson: String) {
        val noteFile = resolveAndValidate(relativePath)
        val jsonFileExtension = if (noteFile.name.endsWith(".pdf")) ".json" else ".html.json"
        val metadataFile = if (noteFile.name.endsWith(".pdf")) {
            File(noteFile.absolutePath.replace(".pdf", ".json"))
        } else {
            File(noteFile.absolutePath.replace(".html", ".json"))
        }
        metadataFile.parentFile?.mkdirs()
        metadataFile.writeText(metadataJson, Charsets.UTF_8)
    }

    fun readStructureJson(): String {
        val root = rootFolder ?: return "[]"
        if (!root.exists()) return "[]"

        val result = JSONArray()
        buildChildNodes(root, "").forEach { result.put(it) }
        return result.toString()
    }

    private fun buildChildNodes(dir: File, parentRelativePath: String): List<JSONObject> {
        return dir.listFiles()
            ?.filter { !it.name.startsWith(".") }
            ?.mapNotNull { buildFileNode(it, parentRelativePath) }
            ?.sortedWith(::compareNodes)
            .orEmpty()
    }

    private fun buildFileNode(file: File, parentRelativePath: String): JSONObject? {
        val relativePath = if (parentRelativePath.isEmpty()) file.name
        else "$parentRelativePath/${file.name}"

        if (file.isDirectory) {
            val node = JSONObject().apply {
                put("name", file.name)
                put("type", "folder")
                put("path", relativePath)
            }

            val children = JSONArray()
            buildChildNodes(file, relativePath).forEach { children.put(it) }
            node.put("children", children)
            return node
        }

        if (file.isFile && (file.name.endsWith(".html") || file.name.endsWith(".pdf"))) {
            val node = JSONObject().apply {
                put("name", file.name)
                put("type", "file")
                put("path", relativePath)
            }
            
            // Handle CSS path only for HTML files
            if (file.name.endsWith(".html")) {
                val cssFile = File(file.absolutePath.replace(".html", ".css"))
                if (cssFile.exists()) {
                    node.put("cssPath", relativePath.replace(".html", ".css"))
                }
            }

            val metadataFile = File(file.absolutePath.replace(Regex("\\.(html|pdf)$"), ".json"))
            val metadata = readMetadata(file)
            if (metadata != null) {
                node.put("metadata", metadata)
            }

            if (metadata != null || !metadataFile.exists()) {
                val fileType = if (file.name.endsWith(".pdf")) "pdf" else "html"
                node.put("fileType", fileType)
            }

            return node
        }

        return null
    }

    private fun compareNodes(left: JSONObject, right: JSONObject): Int {
        val leftIsFolder = left.optString("type") == "folder"
        val rightIsFolder = right.optString("type") == "folder"
        if (leftIsFolder != rightIsFolder) return if (leftIsFolder) -1 else 1
        if (leftIsFolder) return 0
        return getCreatedAt(left).compareTo(getCreatedAt(right))
    }

    private fun getCreatedAt(node: JSONObject): String {
        return node.optJSONObject("metadata")?.optString("createdAt", "") ?: ""
    }

    private fun readMetadata(file: File): JSONObject? {
        val metadataFile = File(file.absolutePath.replace(Regex("\\.(html|pdf)$"), ".json"))
        return try {
            JSONObject(metadataFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            null
        }
    }

    fun scanAllTags(): List<String> {
        val root = rootFolder ?: return emptyList()
        val tags = mutableSetOf<String>()

        root.walk()
            .filter { it.isFile && it.name.endsWith(".json") && !it.name.startsWith(".") }
            .forEach { file ->
                try {
                    val content = file.readText(Charsets.UTF_8)
                    val json = JSONObject(content)

                    if (json.has("tags")) {
                        val tagsArray = json.getJSONArray("tags")
                        for (i in 0 until tagsArray.length()) {
                            val tag = tagsArray.getString(i).trim()
                            if (tag.isNotEmpty()) tags.add(tag)
                        }
                    }

                    if (json.has("paragraphTags")) {
                        val pTagsArray = json.getJSONArray("paragraphTags")
                        for (i in 0 until pTagsArray.length()) {
                            val tag = pTagsArray.getString(i).trim()
                            if (tag.isNotEmpty()) tags.add(tag)
                        }
                    }
                } catch (_: Exception) {
                }
            }

        return tags.sorted()
    }

    fun createNote(parentPath: String, name: String): CreateNoteResult {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val parentDir = if (parentPath.isEmpty()) root else resolveAndValidate(parentPath)

        if (!parentDir.exists()) parentDir.mkdirs()

        val sanitizedName = SecurityUtils.sanitizeFileName(name)
        
        // Determine if this is a PDF file based on the name
        val isPdfFile = sanitizedName.lowercase().endsWith(".pdf")
        val fileName = if (isPdfFile) sanitizedName else "$sanitizedName.html"
        
        val noteFile = File(parentDir, fileName)
        val jsonFile = File(parentDir, if (isPdfFile) sanitizedName.replace(".pdf", ".json") else "$sanitizedName.json")

        // Initialize the file with appropriate content
        if (isPdfFile) {
            // For PDF files, we don't initialize with content since it will be loaded externally
            noteFile.writeBytes(ByteArray(0)) // Empty file
        } else {
            noteFile.writeText("", Charsets.UTF_8)
        }

        val metadata = JSONObject().apply {
            put("id", noteFile.relativeTo(root).path)
            put("tags", JSONArray())
            put("createdAt", java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date()))
            put("paragraphTags", JSONArray())
            if (isPdfFile) {
                put("fileType", "pdf")
            }
        }
        jsonFile.writeText(metadata.toString(2), Charsets.UTF_8)

        val relativePath = noteFile.relativeTo(root).path
        return CreateNoteResult(id = relativePath, htmlPath = relativePath)
    }

    fun createNotebook(parentPath: String, name: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val parentDir = if (parentPath.isEmpty()) root else resolveAndValidate(parentPath)

        val sanitizedName = SecurityUtils.sanitizeFileName(name)
        val notebookDir = File(parentDir, sanitizedName)
        notebookDir.mkdirs()

        return notebookDir.relativeTo(root).path
    }

    fun deleteNote(relativePath: String) {
        val noteFile = resolveAndValidate(relativePath)
        val jsonFile = if (noteFile.name.endsWith(".pdf")) {
            File(noteFile.absolutePath.replace(".pdf", ".json"))
        } else {
            File(noteFile.absolutePath.replace(".html", ".json"))
        }
        val cssFile = File(noteFile.absolutePath.replace(".html", ".css"))

        noteFile.delete()

        if (jsonFile.exists()) jsonFile.delete()
        if (cssFile.exists() && cssFile.name != noteFile.name.replace(".pdf", ".css")) cssFile.delete()
    }
    fun deleteNotebook(relativePath: String) {
        val dir = resolveAndValidate(relativePath)
        if (dir.isDirectory) {
            dir.deleteRecursively()
        }
    }

    fun renameNote(relativePath: String, newName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val noteFile = resolveAndValidate(relativePath)
        val parentDir = noteFile.parentFile ?: throw IllegalStateException("Cannot determine parent directory")

        val sanitizedName = SecurityUtils.sanitizeFileName(newName)
        
        // Determine if this is a PDF file
        val isPdfFile = noteFile.name.endsWith(".pdf")
        val newFileName = if (isPdfFile) sanitizedName else "$sanitizedName.html"
        
        val newNoteFile = File(parentDir, newFileName)
        val newJsonFile = File(parentDir, if (isPdfFile) sanitizedName.replace(".pdf", ".json") else "$sanitizedName.json")
        val newCssFile = File(parentDir, "$sanitizedName.css")

        noteFile.renameTo(newNoteFile)

        val oldJsonFile = if (isPdfFile) {
            File(noteFile.absolutePath.replace(".pdf", ".json"))
        } else {
            File(noteFile.absolutePath.replace(".html", ".json"))
        }
        if (oldJsonFile.exists()) oldJsonFile.renameTo(newJsonFile)

        val oldCssFile = File(noteFile.absolutePath.replace(".html", ".css"))
        if (oldCssFile.exists()) oldCssFile.renameTo(newCssFile)

        return newNoteFile.relativeTo(root).path
    }

    fun renameNotebook(relativePath: String, newName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val dir = resolveAndValidate(relativePath)
        val parentDir = dir.parentFile ?: throw IllegalStateException("Cannot determine parent directory")

        val sanitizedName = SecurityUtils.sanitizeFileName(newName)
        val newDir = File(parentDir, sanitizedName)
        dir.renameTo(newDir)

        return newDir.relativeTo(root).path
    }

    fun moveNote(relativePath: String, targetNotebookPath: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val noteFile = resolveAndValidate(relativePath)
        if (!noteFile.exists()) throw IllegalArgumentException("Note file not found: $relativePath")

        val targetDir = if (targetNotebookPath.isEmpty()) root else resolveAndValidate(targetNotebookPath)
        if (!targetDir.exists()) targetDir.mkdirs()

        val newNoteFile = File(targetDir, noteFile.name)
        if (newNoteFile.exists()) throw IllegalStateException("A note with this name already exists in the target notebook")

        noteFile.renameTo(newNoteFile)

        val baseName = noteFile.nameWithoutExtension
        val oldJsonFile = File(noteFile.parentFile, "$baseName.json")
        if (oldJsonFile.exists()) oldJsonFile.renameTo(File(targetDir, oldJsonFile.name))

        val oldCssFile = File(noteFile.parentFile, "$baseName.css")
        if (oldCssFile.exists()) oldCssFile.renameTo(File(targetDir, oldCssFile.name))

        return newNoteFile.relativeTo(root).path
    }

    fun saveImage(base64Data: String, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")

        val actualData = if (base64Data.contains(",")) {
            base64Data.substringAfter(",")
        } else {
            base64Data
        }

        val bytes = Base64.decode(actualData, Base64.DEFAULT)
        return saveImageBytes(bytes, fileName)
    }

    fun saveImageBytes(bytes: ByteArray, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")

        val sanitizedName = SecurityUtils.sanitizeFileName(fileName)
        val imagesDir = File(root, "assets")
        imagesDir.mkdirs()

        // Ensure a unique file name to avoid overwriting existing assets
        val uniqueName = buildUniqueAssetName(imagesDir, sanitizedName)
        val imageFile = File(imagesDir, uniqueName)
        imageFile.writeBytes(bytes)

        // Return the same protocol-based URL as the Electron client so that
        // notes reference images consistently across platforms (image://<fileName>).
        return "image://$uniqueName"
    }

    fun saveAudio(base64Data: String, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")

        val actualData = if (base64Data.contains(",")) {
            base64Data.substringAfter(",")
        } else {
            base64Data
        }

        val bytes = Base64.decode(actualData, Base64.DEFAULT)

        val sanitizedName = SecurityUtils.sanitizeFileName(fileName)
        val voiceDir = File(root, "assets/voice")
        voiceDir.mkdirs()

        val uniqueName = buildUniqueAssetName(voiceDir, sanitizedName)
        val voiceFile = File(voiceDir, uniqueName)
        voiceFile.writeBytes(bytes)

        // Same convention as images: a custom protocol served by the WebView.
        return "voice://$uniqueName"
    }

    fun saveVideo(base64Data: String, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")

        val actualData = if (base64Data.contains(",")) {
            base64Data.substringAfter(",")
        } else {
            base64Data
        }

        val bytes = Base64.decode(actualData, Base64.DEFAULT)
        return saveVideoBytes(bytes, fileName)
    }

    fun saveVideoBytes(bytes: ByteArray, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val sanitizedName = SecurityUtils.sanitizeFileName(fileName)
        val videoDir = File(root, "assets/video")
        videoDir.mkdirs()

        val uniqueName = buildUniqueAssetName(videoDir, sanitizedName)
        File(videoDir, uniqueName).writeBytes(bytes)

        return "video://$uniqueName"
    }

    /**
     * Moves a recorded video (from a temp location) into `assets/video/` and
     * returns its `video://<fileName>` URL.
     */
    fun saveVideoFile(source: File, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val sanitizedName = SecurityUtils.sanitizeFileName(fileName)
        val videoDir = File(root, "assets/video")
        videoDir.mkdirs()

        val uniqueName = buildUniqueAssetName(videoDir, sanitizedName)
        val target = File(videoDir, uniqueName)
        source.copyTo(target, overwrite = false)
        source.delete()

        return "video://$uniqueName"
    }

    /**
     * Deletes an asset referenced by a `voice://` or `video://` URL. Returns true
     * if the file no longer exists afterwards.
     */
    fun deleteAsset(url: String): Boolean {
        val root = rootFolder ?: return false
        val (subdir, protocol) = when {
            url.startsWith("voice://") -> "assets/voice" to "voice://"
            url.startsWith("video://") -> "assets/video" to "video://"
            else -> return false
        }
        val name = url.removePrefix(protocol).trimStart('/')
        if (name.isEmpty()) return false
        val file = File(root, "$subdir/$name")
        return !file.exists() || file.delete()
    }

    /**
     * Wraps raw 16-bit mono PCM (from {@link AudioRecorder}) into a WAV file and
     * stores it in `assets/voice/`. Returns the `voice://<fileName>` URL.
     */
    fun saveRecording(pcmBytes: ByteArray, sampleRate: Int, fileName: String): String {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")

        val wavBytes = pcmToWav(pcmBytes, sampleRate)

        val sanitizedName = SecurityUtils.sanitizeFileName(fileName)
        val voiceDir = File(root, "assets/voice")
        voiceDir.mkdirs()

        val uniqueName = buildUniqueAssetName(voiceDir, sanitizedName)
        File(voiceDir, uniqueName).writeBytes(wavBytes)

        return "voice://$uniqueName"
    }

    private fun pcmToWav(pcm: ByteArray, sampleRate: Int): ByteArray {
        val channels = 1
        val bitsPerSample = 16
        val byteRate = sampleRate * channels * bitsPerSample / 8
        val blockAlign = channels * bitsPerSample / 8
        val dataSize = pcm.size

        val out = java.io.ByteArrayOutputStream()
        val writeLe = { value: Int, bytes: Int ->
            for (i in 0 until bytes) out.write((value shr (8 * i)) and 0xFF)
        }
        val writeAscii = { s: String -> for (c in s) out.write(c.code) }

        writeAscii("RIFF")
        writeLe(36 + dataSize, 4)
        writeAscii("WAVE")
        writeAscii("fmt ")
        writeLe(16, 4)
        writeLe(1, 2) // PCM format
        writeLe(channels, 2)
        writeLe(sampleRate, 4)
        writeLe(byteRate, 4)
        writeLe(blockAlign, 2)
        writeLe(bitsPerSample, 2)
        writeAscii("data")
        writeLe(dataSize, 4)
        out.write(pcm)

        return out.toByteArray()
    }

    private fun buildUniqueAssetName(dir: File, fileName: String): String {
        var candidate = File(dir, fileName)
        if (!candidate.exists()) return fileName

        val dotIndex = fileName.lastIndexOf('.')
        val base = if (dotIndex > 0) fileName.substring(0, dotIndex) else fileName
        val ext = if (dotIndex > 0) fileName.substring(dotIndex) else ""

        var counter = 1
        while (candidate.exists()) {
            val next = "$base-$counter$ext"
            candidate = File(dir, next)
            counter++
        }
        return candidate.name
    }

    /**
     * Reads an image (or any asset) stored under the "assets" folder of the
     * selected root folder. Used to serve the custom `image://` protocol inside
     * the WebView, mirroring the Electron `protocol.handle('image', ...)` logic.
     */
    fun readAsset(fileName: String): ByteArray? {
        val root = rootFolder ?: return null
        val assetsDir = File(root, "assets")

        // Decode possible URL-encoded characters (spaces, cyrillic, etc.)
        val decodedName = try {
            java.net.URLDecoder.decode(fileName, "UTF-8")
        } catch (_: Exception) {
            fileName
        }

        val assetFile = File(assetsDir, decodedName)

        // Prevent path traversal outside of the assets directory.
        val canonicalAssets = assetsDir.canonicalPath
        val canonicalFile = assetFile.canonicalPath
        if (!canonicalFile.startsWith(canonicalAssets)) return null

        if (!assetFile.exists() || !assetFile.isFile) return null

        return assetFile.readBytes()
    }

    /**
     * Reads a voice memo stored under the "assets/voice" folder of the selected
     * root folder. Used to serve the custom `voice://` protocol inside the WebView,
     * mirroring the `image://` handling in {@link #readAsset(String)}.
     */
    fun readVoiceAsset(fileName: String): ByteArray? {
        val root = rootFolder ?: return null
        val voiceDir = File(root, "assets/voice")

        val decodedName = try {
            java.net.URLDecoder.decode(fileName, "UTF-8")
        } catch (_: Exception) {
            fileName
        }

        val assetFile = File(voiceDir, decodedName)

        // Prevent path traversal outside of the voice directory.
        val canonicalVoice = voiceDir.canonicalPath
        val canonicalFile = assetFile.canonicalPath
        if (!canonicalFile.startsWith(canonicalVoice)) return null

        if (!assetFile.exists() || !assetFile.isFile) return null

        return assetFile.readBytes()
    }

    /**
     * Reads a voice memo and extracts its raw 16-bit mono PCM + sample rate for
     * on-device transcription.
     */
    fun readVoicePcm(fileName: String): PcmAudio? {
        val wav = readVoiceAsset(fileName) ?: return null
        return parseWav(wav)
    }

    /**
     * Resolves and validates a video memo under `assets/video/` (or null).
     */
    fun getVideoFile(fileName: String): File? {
        val root = rootFolder ?: return null
        val videoDir = File(root, "assets/video")

        val decodedName = try {
            java.net.URLDecoder.decode(fileName, "UTF-8")
        } catch (_: Exception) {
            fileName
        }

        val assetFile = File(videoDir, decodedName)

        val canonicalVideo = videoDir.canonicalPath
        val canonicalFile = assetFile.canonicalPath
        if (!canonicalFile.startsWith(canonicalVideo)) return null

        if (!assetFile.exists() || !assetFile.isFile) return null
        return assetFile
    }

    /**
     * Reads a video memo stored under `assets/video/` for the `video://` protocol.
     */
    fun readVideoAsset(fileName: String): ByteArray? {
        return getVideoFile(fileName)?.readBytes()
    }

    private fun parseWav(wav: ByteArray): PcmAudio? {
        if (wav.size < 44) return null

        var sampleRate = 0
        var data: ByteArray? = null
        var offset = 12
        while (offset + 8 <= wav.size) {
            val id = String(wav, offset, 4, Charsets.US_ASCII)
            val size = readIntLE(wav, offset + 4)
            val chunkData = offset + 8

            when (id) {
                "fmt " -> sampleRate = readIntLE(wav, chunkData + 4)
                "data" -> data = wav.copyOfRange(chunkData, chunkData + size)
            }

            offset = chunkData + size + (size % 2)
        }

        if (data == null || sampleRate <= 0) return null
        return PcmAudio(data, sampleRate)
    }

    private fun readIntLE(bytes: ByteArray, offset: Int): Int {
        return (bytes[offset].toInt() and 0xFF) or
            ((bytes[offset + 1].toInt() and 0xFF) shl 8) or
            ((bytes[offset + 2].toInt() and 0xFF) shl 16) or
            ((bytes[offset + 3].toInt() and 0xFF) shl 24)
    }

    fun guessMimeType(fileName: String): String {
        val lower = fileName.lowercase()
        return when {
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
            lower.endsWith(".gif") -> "image/gif"
            lower.endsWith(".webp") -> "image/webp"
            lower.endsWith(".svg") -> "image/svg+xml"
            lower.endsWith(".bmp") -> "image/bmp"
            lower.endsWith(".ico") -> "image/x-icon"
            lower.endsWith(".avif") -> "image/avif"
            lower.endsWith(".wav") -> "audio/wav"
            lower.endsWith(".mp3") -> "audio/mpeg"
            lower.endsWith(".mp4") -> "video/mp4"
            lower.endsWith(".webm") -> "video/webm"
            lower.endsWith(".3gp") -> "video/3gpp"
            else -> "application/octet-stream"
        }
    }

    private fun resolveAndValidate(relativePath: String): File {
        val root = rootFolder ?: throw IllegalStateException("Root folder not set")
        val file = File(root, relativePath)
        SecurityUtils.validatePath(file, root)
        return file
    }
}
