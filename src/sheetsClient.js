import { google } from 'googleapis';
import { logger } from './logger.js';

class GoogleSheetsClient {
  constructor() {
    this.sheets = null;
    this.drive = null;
    this.auth = null;
    this.requestQueue = [];
    this.isProcessing = false;
    this.rateLimitDelay = 100; // ms between requests
  }

  async initialize(credentials) {
    try {
      const { client_id, client_secret, redirect_uri } = credentials;
      
      this.oauth2Client = new google.auth.OAuth2(
        client_id,
        client_secret,
        redirect_uri
      );

      this.sheets = google.sheets({ version: 'v4', auth: this.oauth2Client });
      this.drive = google.drive({ version: 'v3', auth: this.oauth2Client });
      
      logger.info('Google Sheets client initialized');
    } catch (error) {
      logger.error('Failed to initialize Google Sheets client:', error);
      throw error;
    }
  }

  setCredentials(tokens) {
    this.oauth2Client.setCredentials(tokens);
  }

  async refreshAccessToken(refreshToken) {
    try {
      this.oauth2Client.setCredentials({ refresh_token: refreshToken });
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      return credentials;
    } catch (error) {
      logger.error('Failed to refresh access token:', error);
      throw error;
    }
  }

  // Rate-limited API call wrapper
  async makeRequest(fn, retryCount = 3) {
    for (let attempt = 1; attempt <= retryCount; attempt++) {
      try {
        await this.waitForRateLimit();
        return await fn();
      } catch (error) {
        if (error.code === 429 || error.code === 403) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 32000);
          logger.warn(`Rate limit hit, waiting ${delay}ms before retry ${attempt}/${retryCount}`);
          await new Promise(resolve => setTimeout(resolve, delay));
        } else if (attempt === retryCount) {
          throw error;
        }
      }
    }
  }

  async waitForRateLimit() {
    return new Promise(resolve => setTimeout(resolve, this.rateLimitDelay));
  }

  // Get spreadsheet metadata
  async getSpreadsheetMetadata(spreadsheetId) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.get({
        spreadsheetId,
        includeGridData: false,
      });
      return response.data;
    });
  }

  // Get all values from a sheet
  async getSheetValues(spreadsheetId, range) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.get({
        spreadsheetId,
        range,
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'FORMATTED_STRING',
      });
      return response.data.values || [];
    });
  }

  // Batch get multiple ranges
  async batchGetValues(spreadsheetId, ranges) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.batchGet({
        spreadsheetId,
        ranges,
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'FORMATTED_STRING',
      });
      return response.data.valueRanges;
    });
  }

  // Update sheet values
  async updateSheetValues(spreadsheetId, range, values) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.update({
        spreadsheetId,
        range,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values },
      });
      return response.data;
    });
  }

  // Batch update multiple ranges - optimized for multiplayer
  async batchUpdate(spreadsheetId, data) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: {
          valueInputOption: 'USER_ENTERED',
          data,
        },
      });
      return response.data;
    });
  }

  // Append rows to sheet
  async appendValues(spreadsheetId, range, values) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.append({
        spreadsheetId,
        range,
        valueInputOption: 'USER_ENTERED',
        insertDataOption: 'INSERT_ROWS',
        requestBody: { values },
      });
      return response.data;
    });
  }

  // Clear range
  async clearRange(spreadsheetId, range) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.values.clear({
        spreadsheetId,
        range,
      });
      return response.data;
    });
  }

  // Advanced: Use batchUpdate for complex operations
  async batchUpdateSpreadsheet(spreadsheetId, requests) {
    return await this.makeRequest(async () => {
      const response = await this.sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests },
      });
      return response.data;
    });
  }

  // Get sheet properties
  async getSheetProperties(spreadsheetId, sheetName) {
    const metadata = await this.getSpreadsheetMetadata(spreadsheetId);
    const sheet = metadata.sheets.find(s => s.properties.title === sheetName);
    return sheet ? sheet.properties : null;
  }

  // Create a new sheet
  async createSheet(spreadsheetId, sheetName) {
    return await this.batchUpdateSpreadsheet(spreadsheetId, [{
      addSheet: {
        properties: { title: sheetName }
      }
    }]);
  }

  // Watch for changes (setup push notifications)
  async watchSpreadsheet(spreadsheetId, channelId, webhookUrl) {
    return await this.makeRequest(async () => {
      const response = await this.drive.files.watch({
        fileId: spreadsheetId,
        requestBody: {
          id: channelId,
          type: 'web_hook',
          address: webhookUrl,
          expiration: Date.now() + (7 * 24 * 60 * 60 * 1000), // 7 days
        },
      });
      return response.data;
    });
  }

  // Stop watching
  async stopWatch(channelId, resourceId) {
    return await this.makeRequest(async () => {
      await this.drive.channels.stop({
        requestBody: {
          id: channelId,
          resourceId: resourceId,
        },
      });
    });
  }

  // Convert A1 notation to row/col indices
  a1ToIndices(a1) {
    const match = a1.match(/^([A-Z]+)(\d+)$/);
    if (!match) throw new Error('Invalid A1 notation');
    
    const col = match[1].split('').reduce((acc, char) => 
      acc * 26 + char.charCodeAt(0) - 64, 0) - 1;
    const row = parseInt(match[2]) - 1;
    
    return { row, col };
  }

  // Convert indices to A1 notation
  indicesToA1(row, col) {
    let colStr = '';
    let c = col + 1;
    while (c > 0) {
      const mod = (c - 1) % 26;
      colStr = String.fromCharCode(65 + mod) + colStr;
      c = Math.floor((c - 1) / 26);
    }
    return `${colStr}${row + 1}`;
  }

  // Optimized batch operations for multiplayer scenarios
  async optimizedBatchWrite(spreadsheetId, updates) {
    // Group updates by proximity to minimize API calls
    const grouped = this.groupUpdatesByProximity(updates);
    
    const batchData = grouped.map(group => ({
      range: group.range,
      values: group.values,
    }));

    return await this.batchUpdate(spreadsheetId, batchData);
  }

  groupUpdatesByProximity(updates, maxGap = 5) {
    // Sort updates by row
    const sorted = [...updates].sort((a, b) => a.row - b.row);
    const groups = [];
    let currentGroup = null;

    for (const update of sorted) {
      if (!currentGroup || update.row - currentGroup.lastRow > maxGap) {
        if (currentGroup) groups.push(currentGroup);
        currentGroup = {
          startRow: update.row,
          lastRow: update.row,
          updates: [update],
        };
      } else {
        currentGroup.updates.push(update);
        currentGroup.lastRow = update.row;
      }
    }
    
    if (currentGroup) groups.push(currentGroup);

    // Convert groups to range/values format
    return groups.map(group => {
      const startCol = Math.min(...group.updates.map(u => u.col));
      const endCol = Math.max(...group.updates.map(u => u.col));
      const numRows = group.lastRow - group.startRow + 1;
      const numCols = endCol - startCol + 1;

      // Create 2D array
      const values = Array(numRows).fill(null).map(() => Array(numCols).fill(''));

      // Fill in values
      for (const update of group.updates) {
        const rowIdx = update.row - group.startRow;
        const colIdx = update.col - startCol;
        values[rowIdx][colIdx] = update.value;
      }

      return {
        range: `${this.indicesToA1(group.startRow, startCol)}:${this.indicesToA1(group.lastRow, endCol)}`,
        values,
      };
    });
  }
}

export const sheetsClient = new GoogleSheetsClient();
