package com.householdbudget.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Reads text off a receipt photo on the phone (ML Kit, model bundled in the app; nothing leaves the device). */
object Ocr {
    data class Box(val left: Int, val top: Int, val bottom: Int, val text: String) {
        val midY get() = (top + bottom) / 2.0
        val height get() = (bottom - top).toDouble()
    }

    /** Lines of text, top to bottom. Words at the same height are joined, so
     *  "BANANAS" on the left and "1.82" on the right become one line. */
    suspend fun lines(image: Bitmap): List<String> {
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        try {
            val result = recognizer.process(InputImage.fromBitmap(image, 0)).await()
            val boxes = result.textBlocks.flatMap { b -> b.lines }.mapNotNull { l ->
                val r = l.boundingBox ?: return@mapNotNull null
                Box(r.left, r.top, r.bottom, l.text)
            }
            return group(boxes)
        } finally {
            recognizer.close()
        }
    }

    fun group(boxes: List<Box>): List<String> {
        val rows = mutableListOf<MutableList<Box>>()
        for (o in boxes.sortedBy { it.midY }) {
            val ref = rows.lastOrNull()?.firstOrNull()
            if (ref != null && abs(ref.midY - o.midY) < max(ref.height, o.height) * 0.55) rows.last().add(o)
            else rows.add(mutableListOf(o))
        }
        return rows.map { row -> row.sortedBy { it.left }.joinToString("  ") { it.text } }
    }
}

object Images {
    /** A photo from the scanner or the photo picker, the right way up and no bigger than reading needs. */
    suspend fun load(context: Context, uri: Uri, maxSide: Int = 3000): Bitmap? = withContext(Dispatchers.IO) {
        runCatching {
            val bmp = if (Build.VERSION.SDK_INT >= 28) {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { d, info, _ ->
                    d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val s = min(1.0, maxSide.toDouble() / max(info.size.width, info.size.height))
                    if (s < 1) d.setTargetSize((info.size.width * s).toInt(), (info.size.height * s).toInt())
                }
            } else {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                var sample = 1
                while (max(bounds.outWidth, bounds.outHeight) / sample > maxSide * 2) sample *= 2
                val raw = context.contentResolver.openInputStream(uri)?.use {
                    BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
                } ?: return@runCatching null
                val deg = context.contentResolver.openInputStream(uri)?.use { ExifInterface(it).rotationDegrees } ?: 0
                if (deg == 0) raw else Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, Matrix().apply { postRotate(deg.toFloat()) }, true)
            }
            bmp
        }.getOrNull()
    }

    /** Smaller JPEG for upload (receipts stay readable at 2000px). */
    fun uploadJPEG(image: Bitmap, maxSide: Int = 2000): ByteArray {
        val s = min(1.0, maxSide.toDouble() / max(image.width, image.height))
        val scaled = if (s < 1) Bitmap.createScaledBitmap(image, (image.width * s).toInt(), (image.height * s).toInt(), true) else image
        return ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
    }

    /** Stack several scanned pages (a long receipt) into one image. */
    fun stacked(pages: List<Bitmap>): Bitmap? {
        val first = pages.firstOrNull() ?: return null
        if (pages.size == 1) return first
        val width = pages.maxOf { it.width }
        val heights = pages.map { (it.height.toDouble() * width / it.width).toInt() }
        val out = Bitmap.createBitmap(width, heights.sum(), Bitmap.Config.ARGB_8888)
        val c = Canvas(out)
        c.drawColor(android.graphics.Color.WHITE)
        var y = 0
        pages.forEachIndexed { i, p ->
            c.drawBitmap(Bitmap.createScaledBitmap(p, width, heights[i], true), 0f, y.toFloat(), null)
            y += heights[i]
        }
        return out
    }
}
